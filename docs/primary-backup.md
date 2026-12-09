# STP 主备部署与切换说明

## 拓扑

| 角色 | 云厂商 | 公网 IP | 系统 | 说明 |
| --- | --- | --- | --- | --- |
| 主机 | 腾讯云 | 1.15.102.131 | Ubuntu 24.04 | 对外服务，数据以此为准 |
| 备机 | 阿里云 | 218.244.155.70 | Alibaba Cloud Linux 3 | 只读备用，随时可切换 |

两机目录结构一致：`/opt/stp`（backend / frontend/dist / docs / scripts），后端由 pm2 进程 `stp-backend` 运行（端口 3000），nginx 监听 80/8080 反代 `/api/`、`/static/`、`/api-docs` 并托管前端静态产物。数据库均为 MariaDB（主 10.11 / 备 10.5），库名 `tms_vehicle`，连接配置在各自 `backend/.env`（两机 JWT_SECRET 一致，Token 互认）。

## 数据同步（主 → 备）

- 主机 crontab 每 10 分钟执行 `/opt/stp/scripts/sync-to-backup.sh`（源码在本仓库 `scripts/` 下），日志 `/var/log/stp-sync.log`。
- 内容：全量 `mysqldump`（校验完整性后推送备机，**整库删除重建恢复**）+ `backend/uploads` 附件目录。
- 备机数据以主机为准整体覆盖，**备机平时不要单独写数据**；数据最多滞后 10 分钟。
- 依赖：主机 root SSH 公钥已授权到备机（`/root/.ssh/authorized_keys`）。备机腾讯云方向 ufw 仅放行特定来源 SSH，故同步采用主机推送方向，勿改。

## 发版流程

代码变更需**两机都部署**（数据由 cron 自动同步，代码不会）：

1. 主机：同步 `backend/src` 等变更 → `pm2 restart stp-backend`；前端变更则切换 `frontend/dist`。
2. 备机：同样操作（可从主机 `/opt/stp` 直接拉取，两机已互信）。
3. 接口变更同步更新 `docs/openapi.json` 并推送 GitHub。

## 故障切换（主挂 → 备接管）

1. 确认主机故障：`curl http://1.15.102.131/api/health` 无响应或报错。
2. **若主机仍可登录，先停掉主机的同步 cron**，防止备机接管后写入的新数据被旧 dump 覆盖：
   ```bash
   ssh root@1.15.102.131 'crontab -l | grep -v sync-to-backup | crontab -'
   ```
3. 将访问入口切到备机：有域名则把解析改到 `218.244.155.70`；直接用 IP 访问则通知使用备机地址 `http://218.244.155.70`。
4. 备机即成为可写主服务，验证 `curl http://218.244.155.70/api/health`。

## 回切（主机恢复后）

1. 先把备机接管期间的新数据反向同步回主机（在备机执行，方向与平时相反）：
   ```bash
   P=$(grep ^DB_PASSWORD= /opt/stp/backend/.env | cut -d= -f2-)
   mysqldump -h127.0.0.1 -uroot -p"$P" --single-transaction --routines --triggers tms_vehicle | gzip > /tmp/stp_back.sql.gz
   scp /tmp/stp_back.sql.gz root@1.15.102.131:/tmp/
   ssh root@1.15.102.131 'P=$(grep ^DB_PASSWORD= /opt/stp/backend/.env | cut -d= -f2-); mysql -h127.0.0.1 -uroot -p"$P" -e "DROP DATABASE tms_vehicle; CREATE DATABASE tms_vehicle CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"; gunzip -c /tmp/stp_back.sql.gz | mysql -h127.0.0.1 -uroot -p"$P" tms_vehicle'
   ```
   附件同理：`tar -czf - -C /opt/stp/backend uploads | ssh root@1.15.102.131 'tar -xzf - -C /opt/stp/backend'`
2. 确认主机代码为最新版本（落后则先补发版），`pm2 restart stp-backend`。
3. 访问入口切回主机 `1.15.102.131`。
4. 恢复主机同步 cron：
   ```bash
   ssh root@1.15.102.131 '(crontab -l 2>/dev/null; echo "*/10 * * * * flock -n /tmp/stp-sync.lock /opt/stp/scripts/sync-to-backup.sh >> /var/log/stp-sync.log 2>&1") | crontab -'
   ```

## 注意事项

- 切换/回切都会整库覆盖目标机数据，操作前确认方向无误。
- 腾讯云安全组与 ufw 已放行 80/443；SSH 22 仅放行运维来源 IP，新增运维来源需同时改安全组与 ufw。
- 两机 `.env` 中数据库密码、JWT_SECRET 保持一致；修改任一项需两机同步。