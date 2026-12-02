# AGENTS.md — STP 智能运输管理平台 · 项目整体要求

所有在本仓库内工作的智能体与成员，须先阅读本文件。项目技术栈、目录结构、部署方式见 `README.md`，不在本文重复。

## 一、项目背景速览

- 本仓库是 STP（深向智能运输管理平台）的测试环境工程：Vue3 + Naive UI 前端（`frontend/`）、Node.js/Express 后端（`backend/`）、MySQL（`database/`）。
- 外部对接：CRM（任务主数据下发）、WMS（出库）、狮桥（承运商侧 TMS，在途位置查询/上报、司机到达上报）、承运商端。
- 运输状态机：待派单 → 已派单 → 承运商已接单 → 已提车 → 在途 → 已到达 → 已完结；已取消为终态。「在途」是在途监控视角唯一纳入状态；「已到达＋已完结」是运输完成视角任务集合。
- 已确认口径（必须遵守，不得回退）：
  - 运单到达后，狮桥在途点位**停止拉取**；到达标记、到达位置、到达时间的唯一点位来源是**司机到达上报**，未收到上报时回退交付地坐标。
  - 一车一单，VIN 带前缀展示、空显「—」、超长省略（悬停可见全号），同时上列表卡片与详情浮层。
  - 页签角标随筛选联动计数；列表分页默认 20 条/页。
  - 在途详情浮层为 1.0 既有功能，前端实现保留不动。
  - 电子签终态统一为「已过期/已废弃」：CRM 原文「已过期」「已废弃」收单时均归一到该状态，状态同步接口接受直推；台账行签署状态取该 VIN **最新一张签**（物流签完才进入客户签），筛选与显示同口径，不设单独的「已废弃」「已取消」筛选项。
  - 轨迹导航路线由后端在点位上报时调用一次高德并持久化 `transport_track.route_path`，前端读轨迹直接取已存路线，不做逐段实时规划；停留点（P 点）锚定速度为 0 的停车上报点；「定位缺失」功能已整体移除，只保留停留点。
  - 异常审批接受「已到达」任务（异常上报仍维持到达后不接受）；延期分钟按实际到达时间与核准后预测到达时间重算。
  - 电子签长 ID（32 位 hex）详情摘要自动换行保证全号可见；列表与流转表格超长省略、悬停可见全号。

## 二、开发与协作约定

- 前端改动必须过 `npx vue-tsc --noEmit` 类型检查后才算完成。
- 业务口径（点位来源、排序、计数、刷新、回退）变更先与业务确认，再同步前后端实现，避免两端长期不一致。
- 测试演示数据改动须保持与既有业务口径一致（如已完结单轨迹最后一点时间等于到达时间、在途单最后点不触发超时）。
- 附件目录（`~/.trae-cn/attachments/`）只读。

## 三、公网测试服务器部署信息

- **服务器**：阿里云 ECS（Alibaba Cloud Linux 3），公网 IP `218.244.155.70`（私网 `172.30.169.24`），SSH 登录 `ssh root@218.244.155.70`（已配置本机免密公钥）。
- **访问地址**：
  - 前端页面：`http://218.244.155.70`
  - Swagger 文档：`http://218.244.155.70/api-docs/`
  - 后端 API 根路径：`http://218.244.155.70/api`（健康检查 `/api/health`）
  - 初始平台管理员账号：`admin` / `123456`（由 `backend/scripts/seed-portal.js` 初始化）
- **服务器目录与进程**：
  - 部署根目录：`/opt/stp/`（含 `backend/`、`frontend/dist/`、`database/`、`docs/openapi.json`）
  - 数据库：MariaDB 10.5，库名 `tms_vehicle`（连接配置在服务器 `/opt/stp/backend/.env`，切勿覆盖）
  - 后端进程：PM2 托管 `stp-backend`（端口 `3000`，日志 `pm2 logs stp-backend`）
  - Nginx 配置：`/etc/nginx/conf.d/stp.conf`（监听 `80`/`8080`，静态托管 `frontend/dist`，并将 `/api/`、`/static/`、`/api-docs` 反代至 `127.0.0.1:3000`）
- **重新发布步骤**（在本地项目根目录执行）：
  1. 若改动前端，先构建：`cd frontend && npm run build`
  2. 同步代码（排除 `node_modules` 与 `backend/.env`）：
     ```bash
     ssh root@218.244.155.70 "rm -rf /opt/stp/frontend/dist"
     COPYFILE_DISABLE=1 tar --exclude='node_modules' --exclude='.DS_Store' --exclude='backend/.env' -czf - backend database docs/openapi.json frontend/dist | ssh root@218.244.155.70 "tar -xzf - -C /opt/stp"
     ```
  3. 如有新增 SQL 迁移，在服务器执行 `mysql -u root -p tms_vehicle < /opt/stp/database/migrations/<迁移文件>.sql`
  4. 重启服务：`ssh root@218.244.155.70 "chmod -R 755 /opt/stp/frontend/dist && pm2 restart stp-backend && systemctl reload nginx"`
