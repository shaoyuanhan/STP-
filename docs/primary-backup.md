# STP 主备部署与自动切换说明

## 拓扑与访问入口

| 角色 | 云厂商 | 公网 IP | 系统 | 说明 |
| --- | --- | --- | --- | --- |
| 主机 | 腾讯云 | 1.15.102.131 | Ubuntu 24.04 | 对外服务，数据以此为准 |
| 备机 | 阿里云 | 218.244.155.70 | Alibaba Cloud Linux 3 | 只读备用，故障时自动接管 |

- **访问地址：`http://www.siqihan.site`**（裸域 `siqihan.site` 同效）。域名 DNS 托管在 Cloudflare，两条 A 记录均开启 **CF 代理（橙云）**：访客流量经 CF 边缘节点回源，回源来源为 CF 机房 IP，**绕过国内云厂商对未备案域名的 80/443/8080 拦截**，个人内部分享无需备案。
- HTTPS：需在 Cloudflare 控制台把该域名 **SSL/TLS 模式设为 Flexible**（源站仅 HTTP）后即可用 `https://www.siqihan.site`；当前 SSL 为 Off，仅 HTTP 可用。
- 代理模式下切换 DNS 记录内容即切换回源目标，**边缘 IP 不变，切换即时生效**，无 DNS 缓存等待。
- 两机目录结构一致：`/opt/stp`（backend / frontend/dist / docs / scripts），后端 pm2 进程 `stp-backend`（端口 3000），nginx 监听 80/8080。数据库 MariaDB（主 10.11 / 备 10.5），库 `tms_vehicle`，两机 `.env` 的数据库密码与 JWT_SECRET 一致，Token 互认。

## 自动故障切换（已实测）

三个脚本（源码在本仓库 `scripts/`，部署于两机 `/opt/stp/scripts/`）：

1. **`failover-watchdog.py`（备机，cron 每分钟）**
   - 探测主机 `http://1.15.102.131/api/health`（按 IP 访问，不受备案拦截影响）；
   - 连续 **3 次**失败 → 调 Cloudflare API 把两条 A 记录回源 IP 改为备机 → 流量自动到备机；
   - 之后持续探测，主机连续 **5 次**健康 → 写 `/opt/stp/.failback-ready` 标记，等主机代理回切；
   - 通过 CF API 读到记录已回指主机且主机健康 → 复位为主机模式。
   - 日志 `/var/log/stp-failover.log`，状态 `scripts/.failover-state.json`。
2. **`failback-agent.sh`（主机，cron 每分钟）**
   - 见到备机标记后：从备机**拉取**全量 dump + uploads → 校验完整性 → 整库恢复到主机 → 比对表数/任务数一致 → CF API 切回主机 → 恢复主机同步 cron → 删除标记；
   - 任一步失败则不动 DNS，留在备机承载，下分钟重试。日志 `/var/log/stp-failback.log`。
   - 采用主机主动拉方向：主机→备机 SSH 已互信；备机→主机 SSH 被腾讯云安全组限制，无需开通。
3. **`sync-to-backup.sh`（主机，cron 每 10 分钟）**
   - 全量 dump + uploads 推送备机覆盖恢复（备机数据最多滞后 10 分钟）；
   - **防覆盖保护**：先经 CF API 读记录回源 IP，若已切到备机则跳过本次同步，故障期间绝不覆盖备机新数据。日志 `/var/log/stp-sync.log`。

数据一致性前提：**同一时刻只有一边承载写入**（由 DNS 回源方向决定），切换/回切均先同步数据再改 DNS，因此停机期间备机产生的数据会在回切时完整带回主机，不丢失。

Cloudflare API Token 存放于两机 `/opt/stp/scripts/.cf-token`（chmod 600，**不入库**），权限仅「编辑 siqihan.site 的 DNS」。

## 发版流程

代码变更需**两机都部署**（数据由 cron 自动同步，代码不会）：

1. 主机：同步 `backend/src` 等变更 → `pm2 restart stp-backend`；前端变更则切换 `frontend/dist`。
   - **云端前端构建须带隐藏开关**（暂时隐藏「发运地点管理」「承运商月报」菜单，本机开发不隐藏）：
     `VITE_HIDE_MENU=/pickup-points,/carrier-report npm run build`。恢复显示时去掉该环境变量重新构建部署即可。
2. 备机：同样操作（可从主机 `/opt/stp` 拉取，主机→备机 SSH 已互信；备机→主机方向受限）。
3. 接口变更同步更新 `docs/openapi.json` 并推送 GitHub。

## 手动干预（自动机制失效时）

- 手动切到备机：Cloudflare 控制台把两条 A 记录内容改为 `218.244.155.70`（保持橙云代理）；主机同步脚本会自动跳过。
- 手动切回主机：先按 `failback-agent.sh` 的步骤把备机数据恢复到主机，再把记录改回 `1.15.102.131`。
- 暂停自动切换：备机 `crontab -e` 注释 failover-watchdog 行；主机注释 failback-agent 行。

## 注意事项

- 腾讯云 ufw 已放行 80/443/8080；SSH 22 仅放行运维来源 IP。安全组与 ufw 双层都需放行才通。
- 修改 `.env` 中数据库密码、JWT_SECRET 需两机同步。
- CF 免费版回源节点在海外，国内访问延迟略高于直连，内部分享可接受；如后续完成备案，可把 A 记录改回「仅 DNS」（灰云）直连主机，脚本中 `proxied` 参数同步改为 False。