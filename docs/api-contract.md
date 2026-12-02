# STP 重构统一契约 v2（前后端并行开发依据）

> 依据：《STP 智能运输管理平台 后端技术方案》《STP 智能运输管理平台 前端技术方案》《TMS-整车发运系统PRD》。
> 本文件是本次重构的**唯一接口契约**，与旧实现冲突时以本文件为准。

## 1. 总览

- 后端：Node.js + Express + MySQL（库名 `tms_vehicle`），端口 **3000**
- 前端：Vue3 + Vite + TypeScript + Pinia + Naive UI + Axios，dev 端口 **5173**，`/api` 代理到 `http://localhost:3000`
- 字段命名：**内部管理接口用 snake_case**（与数据库一致）；**外部接口 `/api/external/*` 用 camelCase**（按后端技术方案 3.1 示例）
- 金额：DECIMAL(12,2)，mysql2 可能以字符串返回，前端展示/计算前 `Number()`

## 2. 统一响应与错误码

所有接口（含外部接口）返回：

```json
{ "code": "00000", "message": "success", "data": { } }
```

| code | 含义 | HTTP |
| --- | --- | --- |
| 00000 | 成功 | 200 |
| A0001 | 参数校验失败 | 400 |
| A0002 | 业务校验失败（重名、VIN 不匹配等） | 400 |
| B0001 | 系统内部异常 | 500 |
| C0001 | 重复请求（幂等拦截） | 409 |
| D0001 | 状态不允许该操作 / 版本冲突 | 409 |
| D0002 | 数据不存在 | 404 |

分页请求 `?page=1&size=10`，`data` 为 `{ list, total, page, size }`。

## 3. 状态机与核心业务规则

### 3.1 任务状态（shipping_task.status）

```
WAIT_DISPATCH 待派单 → DISPATCHED 已派单 → CARRIER_ACCEPTED 承运商已接单 → PICKED 已提车
→ OUTBOUND 已出库 → IN_TRANSIT 在途 → ARRIVED 已到达 → FINISHED 已完结
WAIT_DISPATCH → CANCELLED 已取消（CRM 取消）
DISPATCHED → WAIT_DISPATCH（取消派单）；DISPATCHED → DISPATCHED（改派换承运商）
```

**已确认：司机先办提车（发运）、仓库后出库，出库完成即进入在途（线性主链），必须逐步流转。**

转换触发：
- 派单（STP）：WAIT_DISPATCH→DISPATCHED，写 dispatch_record(DISPATCH) + status_log
- 接单（承运商 #12 POST /shipping-tasks/accept）：DISPATCHED→CARRIER_ACCEPTED，回填司机、承运单号、计划提车日期和预计到达时间；任务尚无计划提车日期时接单必填。新司机可在接单时按 driverName+phone+idCard+驾驶证有效期自动建档，并生成司机登录账号
- 取消接单（承运商 #12 POST /shipping-tasks/cancel-accept）：CARRIER_ACCEPTED→DISPATCHED，清除接单时回填的司机、承运单号、计划提车日期和预计到达时间
- 提车（#12 POST /shipping-tasks/pickup，=司机提车发运+拍照）：CARRIER_ACCEPTED→PICKED，回填 ship_time（实际提车日期=发运时间，允许早于计划提车日期，不得晚于当前日期）；照片 URL 结构化写 status_log.photos；提车后待仓库出库
- 出库（WMS #8）：PICKED→OUTBOUND→IN_TRANSIT，回填 outbound_date（出库时间不得早于发运时间，不得晚于当前时间）；OUTBOUND 为出库瞬时留痕节点，任务当前状态直接置 IN_TRANSIT（PRD：在途=确认发车后、未到达前）
- 到达（#12 POST /shipping-tasks/arrive）：→ARRIVED，回填 arrive_time；可选 actualFreight/mileage/arriveTime 回填实际运费、里程、到达时间；到达照片 photos（http(s) URL 数组）结构化写 status_log.photos，重复回传同样同步照片；mileage 覆盖 CRM 下发里程，未传沿用任务主表里程；一车一单，vehicles 兼容传入但仅允许 1 台且 VIN/金额须与任务一致；缺省按计划运费/当前时间/任务里程生成待对账运费单；到达时间须晚于提车发运/出库时间且不得晚于当前时间
- 完结（#12 POST /shipping-tasks/finish）：ARRIVED→FINISHED，回填 finish_time，同步运费单 finish_time；交接照片 photos（http(s) URL 数组）结构化写 status_log.photos，重复回传同样同步照片；当前时间须晚于到达时间

**时间校验**：各节点时间只能顺着流程往后，且不得回传未来时间（违反返回 A0001/A0002）。

**幂等**：各状态重复回传仅补记日志，不回退已推进状态；不允许跳步（如未提车直接出库返回 D0001）。

**CRM 取消规则（#3 查询 / #6 取消）**：
- WAIT_DISPATCH：可取消
- DISPATCHED：不可，提示"请先在 STP 取消派单"
- CARRIER_ACCEPTED：不可，提示"需联系承运商取消接单"
- OUTBOUND 及之后：不可，"车辆已出库发运，不可取消"
- 取消时：任务置 CANCELLED（cancel_reason/cancel_time），关联活跃（未完成签署、未更换）电子签明细置已取消

**取消派单（STP 内部）**：仅 DISPATCHED（司机未接单）→ WAIT_DISPATCH；原因枚举：承运商无法履约/调度调整/其他 + 补充说明（非必填）；清空 carrier_id/driver_id。此时尚未接单，不清除 CRM 已下发的计划提车日期。承运商取消接单走 #12 cancel-accept，会清除接单回填信息。

**版本控制（多人冲突）**：shipping_task.version，每次 UPDATE +1。派单/取消派单/改派请求必须携带 `version`，不匹配返回 D0001"任务状态已变化，请刷新后重试"。列表/详情返回 version。allowedActions 由状态计算：
- WAIT_DISPATCH：`["DISPATCH","BATCH_DISPATCH"]`
- DISPATCHED：`["CANCEL_DISPATCH","REASSIGN"]`
- 其余：`[]`

### 3.2 试用车、系统预计到达与数据权限

`task_type` 与 `task_source`（CRM / MANUAL）正交。已有任务和手工建单默认 `DELIVERY`（整车销售）。`TRIAL` 为试用车。

- 整车销售：`WAIT_DISPATCH → DISPATCHED → CARRIER_ACCEPTED → PICKED → OUTBOUND → IN_TRANSIT → ARRIVED → FINISHED`
- 试用车：`WAIT_DISPATCH → DISPATCHED → CARRIER_ACCEPTED → PICKED（只写状态日志）→ IN_TRANSIT（同一事务自动推进，跳过 WMS）→ ARRIVED → FINISHED`
- 手工建单仍是提车后直接进入在途，不改这条现有行为。试用车单独先记 `CARRIER_ACCEPTED → PICKED`，再写 `PICKED → IN_TRANSIT` 系统日志。

**系统预计到达时间** `system_estimated_arrive_time`：整车和试用车用同一个函数。派单、改派时计算并写入，随派单报文 `systemEstimatedArriveTime` 推送给狮桥。取消派单清空。

- 备车：提车地含合肥或临沂 = 1 天，其余 = 2 天
- 在途：里程 ÷ 500 公里/天。优先该任务已有的计划里程 `mileage`，没有再用导航里程 `route_mileage`
- 结果 = 派单时刻 + 备车天数 + 在途天数
- 里程无法计算时该字段留空，派单本身不失败

司机预计到达 `estimated_arrive_time` 仍是狮桥接单回传，选填。不传也接单成功；传了则校验格式后写入。它和上面的系统预计到达不是同一个字段。

试用车调用 `POST /api/external/wms/outbound-status` 直接返回 D0001：试用车任务无 WMS 出库交互。试用车调用 `POST /api/external/esign/sync` 直接拦截：试用车任务无需电子签。

**数据权限** `dataScope`，请求头 `X-Data-Scope`。缺省或非法值按 `ALL`。

- `ALL`：全部数据（系统管理员）
- `TRIAL_ONLY`：只看 `task_type = TRIAL`（试用车专员）。操作非试用车任务返回无权限
- `DELIVERY_ONLY`：只看整车销售。助手里预留，演示切换不加这个角色

过滤范围：发运任务列表、导出、详情；派单、改派、取消派单；在途和历史运单、地图点位、运单详情；运费列表、导出、详情、调价和对账；电子签台账列表。工作台的任务状态分布、今日新增、待对账金额按同一范围汇总。`TRIAL_ONLY` 时待签署电子签数量为 0。

演示顶栏只有「系统管理员 / 试用车专员」。

### 3.3 单号规则（sys_sequences，均按日重置除 CAR）

| 单号 | 规则 | 示例 |
| --- | --- | --- |
| 任务单号 | FY+yyyyMMdd+4 位 | FY202610190001 |
| 运费单号 | YF+yyyyMMdd+4 位 | YF202610190001 |
| 承运商编码 | CAR-3 位（全局） | CAR-001 |
| 批量派单批次号 | PD+yyyyMMdd+4 位 | PD202610190001 |

**任务单号由 STP 自动生成，CRM 不传**（既有需求）。

## 4. 数据库（后端技术方案 2.4 全量落地）

11 张业务表 + sys_sequences，**所有表统一含审计字段**：`id, create_id, create_name, create_time, update_id, update_name, update_time, deleted(0/1)`。所有查询过滤 `deleted=0`。系统触发时 create_name/update_name 记来源：CRM 系统/狮桥物流/WMS 系统/系统管理员。

| 表 | 关键字段（业务） | 说明 |
| --- | --- | --- |
| carrier | carrier_code(uk), **external_carrier_id(uk 第三方承运商ID)**, carrier_name(uk), contact_person, contact_phone, cooperation_routes, remark, status **tinyint 1 合作中/0 已停用** | 第三方ID选填；派单/回传可用其定位 |
| driver | driver_name, **carrier_id(必填)**, **external_driver_id**, phone, id_card, license_no, license_type, license_valid_from, license_valid_to, source **tinyint 1 自建/2 狮桥同步**, status tinyint 1/0 | **司机档案按承运商隔离**：一家承运商一份档案，同身份证可在不同承运商各自建档；唯一键为 (carrier_id, external_driver_id) 与 (carrier_id, id_card)；姓名身份证不可改；第三方ID选填 |
| shipping_task | task_no(uk), **task_type（DELIVERY/TRIAL，默认 DELIVERY，与 task_source 正交）**, apply_no, **order_no(uk)**, transport_no, customer_name, region, sales_person, sales_phone, delivery_area, **delivery_address**, receiver_phone, factory, storage_location, ship_method, ship_location, start/end 经纬度, customer_expected_pickup_time（CRM 下发客户预计提车时间）, plan_pickup_date（承运商接单返回计划提车日期）, estimated_arrive_time（司机预计到达，接单选填）, **system_estimated_arrive_time（派单时刻 + 备车天数 + 里程/500 天；备车合肥或临沂 1 天、其余 2 天；里程优先计划里程，没有再用导航里程；算不出留空；取消派单清空）**, outbound_date, ship_time, arrive_time, **predicted_arrive_time（创建时落库：创建时间+24h+里程/500×24h）**, **remaining_minutes（预计剩余分钟，后端按导航里程/日均500km折算，已完结为空）**, **delay_minutes（延期分钟=实际到达−预测到达，未延期不记录）**, finish_time, carrier_id, driver_id, plan_freight, **mileage(CRM 下发里程)**, actual_freight, status, cancel_reason, cancel_time, remark, **version** | 一个申请可包含多个订单；每个订单一个任务一台车（一车一单） |
| shipping_task_vehicle | task_id, task_no(冗余), vin, order_no, report_no, plan_freight(单台), actual_freight, ship_location, vehicle_model, engine_config, cabin_type | **一车一单：每个任务仅 1 台车**；head.plan_freight=该车计划运费 |
| dispatch_record | task_id, task_no, action(DISPATCH/REASSIGN/CANCEL_DISPATCH), carrier_id, driver_id, batch_no, dispatch_person, dispatch_time, cancel_reason, remark | 派单备注存此表 remark |
| task_status_log | task_id, task_no, from_status(初始 null), to_status, source(STP/CRM/SQ狮桥/CARRIER承运商通用回传/WMS), operator, remark, photos | 每次状态流转一条；提车照片 URL 写入 photos（JSON 数组） |
| transport_track | task_id, task_no, transport_no(狮桥 SQ+日期+任务补零), longitude, latitude, location_desc, speed, report_time | |
| freight_bill | freight_no(uk), task_id, task_no, carrier_id, driver_id, start_location, end_location, mileage, plan_freight, actual_freight, finish_time, reconcile_status tinyint 0 待对账/1 已对账, reconcile_time, reconciler | 到达时生成；mileage 继承任务主表（回传值优先） |
| freight_adjust_log | freight_bill_id, freight_no, before_freight, after_freight, adjust_reason, operator | 每次修改一条 |
| esign_record | esign_id+vin(uk), task_id, task_no, vin, apply_no, sign_type, trigger_node, sign_party, initiate_time, sign_status **全量透传 CRM 原文**（未签署 / 深向-客户-待客户签署 / 深向-物流-待物流签署 / 深向-物流-完成签署 / 深向-物流-客户-待客户签署 / 深向-物流-客户-待物流签署 / 已完成签署）＋STP 叠加态（已更换 / 已取消）, sign_time, receipt_time | **以 VIN 为主键挂电子签号**：一个电子签+一个 VIN 为一行明细（一签多 VIN 拆行），每台车至多一条活跃（当前）电子签；**存在时机（CRM 侧按运输节点同步）**：物流交接单于承运商提车（任务在途）后同步、客户交接单于司机到达后同步，运输前不同步；按 VIN+orderNo（优先）或 VIN+applyNo 匹配任务；签署状态变更与更换电子签均由 CRM 同步（更换时该 VIN 活跃旧明细置已更换；已更换/已取消明细不可被 CRM 状态透传覆盖）；回执按 esign_id 整签回写全部 VIN 行 |

## 5. 内部管理接口（/api，snake_case）

### 5.1 通用
- `GET /api/health` → `{ok:true}`
- `GET /api/stats` → 工作台统计：各状态任务数、今日新增、待对账笔数/金额、在途数、电子签待签署份数（非终态：未完成签署且未更换/未取消，按 esign_id 去重，一签多 VIN 不重复计；结构自定，前端适配）。请求头 `X-Data-Scope` 为 `TRIAL_ONLY` / `DELIVERY_ONLY` 时，任务数、今日新增、待对账金额只统计对应 `task_type`；`TRIAL_ONLY` 时待签署电子签为 0
- `GET /api/dictionaries` 与 `GET /api/app/allEnums` → `{ taskStatus:[{value,label}], taskType:[{value:'DELIVERY',label:'整车销售'},{value:'TRIAL',label:'试用车'}], carrierStatus:[{value:1,label:'合作中'},{value:0,label:'已停用'}], driverStatus:[...], driverSource:[{value:1,label:'自建'},{value:2,label:'狮桥同步'}], reconcileStatus:[{value:0,label:'待对账'},{value:1,label:'已对账'}], esignStatus:[{value:'未签署',label:'未签署'},…（CRM 原文 7 态）…,{value:'已更换',label:'已更换'},{value:'已取消',label:'已取消'}], cancelReasons:['承运商无法履约','调度调整','其他'] }`

### 5.2 承运商
- `GET /api/carriers?carrier_name=&carrier_code=&external_carrier_id=&contact_person=&contact_phone=&status=&page=&size=` → 按字段分项模糊筛选；list 含 driver_count（关联启用司机数）。同时支持 `POST /api/carriers/queryPage`（body 可用 camelCase，`pageSize` 映射为 `size`）与 `POST /api/carriers/export`
- `GET /api/carriers/enabled` → 全部合作中承运商，不分页
- `GET /api/carriers/:id` → 承运商详情（含在册启用司机数）
- `POST /api/carriers` `{carrier_name*, external_carrier_id, contact_person*, contact_phone*, cooperation_routes, remark}` → 编码自动生成，名称/第三方ID 去重(A0002)
- `PUT /api/carriers/:id` 同上字段（编码只读；名称/第三方ID 改名校验去重）
- `PUT /api/carriers/:id/status` `{status: 1|0}` 停用后不可被派单、在途不受影响

### 5.3 司机
- `GET /api/drivers?driver_name=&phone=&id_card=&license_no=&external_driver_id=&carrier_id=&status=&page=&size=` → 按字段分项模糊筛选；list 含 carrier_name（所属承运商名称）
- `POST /api/drivers` `{name*, external_driver_id, phone*, id_card*, license_no, license_type, license_valid_from*, license_valid_to*, carrier_id*, remark}` source=1；身份证/第三方ID 在该承运商内查重（A0002）
- `PUT /api/drivers/:id` 姓名/身份证不可改（A0002），carrier_id 可改归属（改后仍在该承运商内查重）
- `PUT /api/drivers/:id/status` `{status:1|0}` 停用后不可分派、不影响在途
- `GET /api/drivers/options?carrier_id=` → 该承运商名下启用的司机 `[{id,name,phone,license_type}]`（狮桥接单模拟用）
- `POST /api/drivers/queryPage`、`POST /api/drivers/export`：与 GET 列表/导出同筛选，body 支持 camelCase 与 `pageSize`
- `GET /api/drivers/import/template`（别名 `/api/drivers/import-template`）下载 xlsx 模板；`POST /api/drivers/import` multipart 字段 `file`，按承运商编码逐行建档。同一承运商内身份证/第三方司机 ID 唯一，导入成功后自动生成司机登录账号。逐行独立事务，返回 `{total,success,failed,results[]}`

### 5.4 发运任务
- `GET /api/shipping-tasks?task_no=&order_no=&apply_no=&vin=&customer_name=&status=&carrier_id=&start_date=&end_date=&plan_pickup_start=&plan_pickup_end=&page=&size=`
  同时支持 `POST /api/shipping-tasks/queryPage` 与 `POST /api/shipping-tasks/export`（camelCase / pageSize；派单类写接口同时接受 taskId/carrierId 等驼峰字段）。列表仍按登录账号的承运商数据权限过滤，并叠加 `X-Data-Scope`。可按 `task_type=DELIVERY|TRIAL` 筛选。
  list 行：`id, task_no, order_no, apply_no, customer_name, vins(GROUP_CONCAT 顿号), vehicle_models, ship_location, delivery_address, carrier_name, driver_name, plan_freight, route_mileage, actual_mileage, plan_pickup_date, outbound_date, ship_time, arrive_time, finish_time, cancel_time, delay_minutes, status, create_time, version`
- `GET /api/shipping-tasks/:id` → `{ task(head 全字段+carrier_name/driver_name/driver_phone), vehicles:[], dispatchRecords:[], statusLogs:[], tracks:[], esigns:[], allowedActions:[] }`
- `GET /api/shipping-tasks/address-suggestions?keyword=&city=&limit=` → `{list,total}`；关键词必填且不超过 100 字，`city` 可选（城市名称、citycode 或 adcode，传入后限定城市），`limit` 默认 10、范围 1-20。候选按区县 adcode 精确匹配本地三级区划，返回 `id/name/detail_address/formatted_address/area/region_codes/province/city/district/adcode/longitude/latitude`；`area` 为「省|市|区」，`region_codes` 依次对应级联省、市、区编码。无精确区县、坐标或与关键词无关的候选不返回，服务不可用时提示手动选择省市区。
- `POST /api/shipping-tasks/dispatch` `{task_id*, carrier_id 或 external_carrier_id*, remark, version*}` → 承运商支持 STP 内部ID 或第三方ID；按第 3.2 节公式写入 `system_estimated_arrive_time` 并放进狮桥报文；里程算不出则该字段为空，派单仍成功。`TRIAL_ONLY` 派整车任务返回无权限。狮桥同步模拟（返回同步说明文案）
- `POST /api/shipping-tasks/dispatch/cancel` `{task_id*, reason*, remark, version*}` → 清空 `system_estimated_arrive_time`
- `POST /api/shipping-tasks/dispatch/reassign` `{task_id*, carrier_id 或 external_carrier_id*, remark, version*}`（仅 DISPATCHED，按改派时刻重算系统预计到达）
- `POST /api/shipping-tasks/batch-dispatch` `{task_ids*:[], carrier_id 或 external_carrier_id*, remark}` → `{ dispatched:n, total_freight:成功单计划运费合计, skipped:[{task_id, task_no, reason}] }`，每单写 dispatch_record（batch_no 同批相同）

### 5.5 在途监控
- `GET /api/tracking/tasks?scope=&task_no=&order_no=&apply_no=&transport_no=&customer_name=&vin=&carrier_id=&task_type=&page=&size=`
  同时支持 `POST /api/tracking/tasks/queryPage`。点位拉取与在途落库规则不变。
  - `scope=transit`（默认）→ 仅「在途」任务，用于在途监控页
  - `scope=history` → 仅「已完结」任务，按完成时间倒序，用于历史轨迹子页面
  - 行内含 VIN/车型（车辆明细聚合）与最近一条位置 `latest_track:{transport_no,location_desc,longitude,latitude,speed,report_time}`（无回传为 null）
- `GET /api/tracking/tasks/:id` → `{ task, statusLogs, tracks(时间升序) }`（在途与历史轨迹共用）
- `POST /api/tracking/pull?from=&to=` → 手动触发一次点位拉取（联调/演示用，需 `PORTAL_DEV_TOOLS=1`）
- **点位来源**：STP 定时拉取狮桥（`LQ_TRACKING_URL`，默认每 5 分钟，`LQ_TRACKING_INTERVAL_MS` 可调），按订单号→任务单号→VIN 匹配任务，同任务同上报时间幂等，仅「在途」任务落库（其余状态不记点位）；未配置 `LQ_TRACKING_URL` 则不启用，原推送接口 `/api/external/tracking/report` 仅保留兼容

### 5.6 结算管理
- `GET /api/freight-bills?freight_no=&task_no=&order_no=&apply_no=&vin=&carrier_id=&reconcile_status=&start_time=&end_time=&page=&size=` → 含合计 amount。同时支持 `POST /api/freight-bills/queryPage` 与 `POST /api/freight-bills/export`（vin 按任务车辆模糊匹配）。列表、导出、详情、调价和对账按 `X-Data-Scope` 通过任务 `task_type` 过滤
- `GET /api/freight-bills/:id/detail` → `{ bill, adjustLogs:[] }`（无修改则空数组）
- `PUT /api/freight-bills/:id/freight` `{actual_freight*, reason*}` → 仅待对账可改（已对账 A0002），写调整记录
- `POST /api/freight-bills/:id/reconcile` → 0→1，reconciler=系统管理员

### 5.7 电子签台账
- `GET /api/esign-records?esign_id=&task_no=&order_no=&vin=&apply_no=&sign_status=&page=&size=`
  同时支持 `POST /api/esign-records/queryPage` 与 `POST /api/esign-records/export`。sign_status 全量透传 CRM 原文等值匹配，也可传数字码 1/2/3（1 深向-物流-待物流签署 / 2 已完成签署 / 3 已取消）。`TRIAL_ONLY` 不返回整车电子签
- 行粒度：**以 VIN 为主键挂电子签号**，一个电子签+一个 VIN 为一行明细；同一电子签覆盖多个 VIN 时按 VIN 拆为多行，每台车至多一条活跃（当前）电子签；签署状态为 CRM 原文透传（一签多 VIN 时整签活跃明细状态一致），签署时间/回执时间整签一致；**存在时机**：物流交接单仅出现于在途及以后（在途/已到达/已完结/取消前已在途）的任务，客户交接单仅出现于司机到达及以后（已到达/已完结/取消前已到达）的任务；列表按 VIN 分组、同 VIN 最新电子签在前，**VIN 为台账首列**（列表与导出一致，电子签 ID 次之）；电子签 ID 优先展示 CRM 同步的真实签号，缺失时回退原型编号

### 5.8 管理查询兼容与公共支撑接口
- 承运商、司机、发运任务、运费单、电子签台账保留原 GET 列表，同时支持 `POST {资源路径}/queryPage`，请求体使用 camelCase，`pageSize` 自动映射为 `size`
- 在途监控支持 `POST /api/tracking/tasks/queryPage`
- 上述资源均支持 `POST {资源路径}/export`，并保留原 GET 导出
- 操作日志：`POST /api/operationLog/queryPage`、`GET /api/operationLog/:id`
- 城市字典：`GET /api/app/allCities`
- 文件：`POST /api/bos/file/upload`、`GET /api/bos/file/url`、`GET /api/bos/file/temporary-url`、`GET /api/bos/file/exist`、`GET /api/bos/file/content`、`DELETE /api/bos/file/delete`

## 6. 外部接口（/api/external，camelCase，均幂等）

**统一定位**：优先 `orderNo`（订单号，一车一单唯一），其次 `taskNo`，兼容 `applyNo`（须唯一对应单任务，多订单时提示改用 orderNo）；都无 → A0001。

**路径别名**（与原路径同一处理函数）：CRM 类接口另挂 `/api/external/crm/...`，狮桥/承运商回传另挂 `/api/external/sq/...`（司机同步另有 `/api/external/sq/drivers/batch-sync`）。原 `/api/external/...` 路径保留。

| # | 方法 路径 | 调用方 | 请求（关键字段） | 响应 data |
| --- | --- | --- | --- | --- |
| 1 | POST /shipping-tasks/receive | CRM | applyNo*, customerName*, taskType?（DELIVERY/TRIAL，默认 DELIVERY；另挂 POST /trial-tasks/receive，未传 taskType 时按 TRIAL）, vehicles*:[{vin*, orderNo*, reportNo, planFreight, mileage?, shipLocation*（或顶层统一提供）, vehicleModel, engineConfig, cabinType}]（**一申请多订单，每个订单一台车并生成独立任务，单次 ≤200**）, region, salesPerson, salesPhone, deliveryArea, deliveryAddress*, receiverName, receiverPhone, factory*, storageLocation*, shipMethod, pickupArea（提车地区，格式：省|市|区）, pickupAddress（提车详细地址）, pickupContact（提车联系人）, pickupPhone（提车联系电话）, customerExpectedPickupTime?（CRM 客户预计提车时间，兼容旧字段 planPickupDate）, startLongitude/startLatitude/endLongitude/endLatitude?, mileage?, operator?, remark | `{applyNo, total, mileage, tasks:[{orderNo, taskNo, vin, status, created}]}`；orderNo 全局幂等，同一申请重复下发返回原任务（created=false），订单已属于其他申请 → C0001；task_type 落库，初始状态 WAIT_DISPATCH |
| 2 | POST /esign/sync | CRM | esignId*, vin*（单 VIN 兼容）或 vinList*:[vin]（**一签多 VIN，每个 VIN 拆一行明细**，与 vin 二选一）, orderNo*（VIN+订单号定位任务，推荐）或 applyNo（VIN+申请号，须唯一对应单任务；vin 查车辆明细）, signType='物流电子签', triggerNode, signParty, signStatus（初始签署状态，CRM 原文，缺省「未签署」） | `{esignId, total, signStatus, created, replaced, reactivated, skipped}`；**同步时机（CRM 侧职责）**：物流交接单于承运商提车（任务在途）后同步，客户交接单于司机到达后同步，运输前不同步；**以 VIN 为主键挂电子签号，更换电子签由 CRM 同步**：VIN 已有活跃（未更换、未取消）的其他电子签时旧明细置为已更换、新电子签成为该 VIN 当前电子签；按 (esignId, VIN) 幂等：已存在且活跃的明细跳过、曾被更换的明细重新启用（状态按本次推送重置）；任一 VIN 未匹配到任务 → D0002 整体失败不落库；试用车任务直接拦截（D0001，试用车任务无需电子签） |
| 3 | GET /shipping-tasks/cancel-check?orderNo= | CRM | -（定位优先 orderNo，兼容 applyNo/taskNo） | `{taskNo, status, cancellable, message}` |
| 4 | POST /esign/receipt-sync | 狮桥 | esignId*, receiptTime?, operator? | `{esignId, signStatus, receiptTime, idempotent}`（回执确认并写入 receipt_time，一签多 VIN 时整签全部明细行回写；重复回执幂等；signStatus 为整签汇总口径：全部已完成签署→已完成签署、全部已更换→已更换、全部已取消→已取消、否则取第一个活跃明细的当前状态） |
| 5 | POST /shipping-tasks/cancel | CRM | orderNo*（推荐）/ applyNo / taskNo, cancelReason*, operator?（CRM 操作人账号，写状态日志展示） | 按取消规则校验；关联活跃（未完成签署、未更换）电子签明细置已取消 |
| 6 | POST /wms/outbound-status | WMS | orderNo/taskNo（兼容 applyNo）, outboundTime? | PICKED→OUTBOUND→IN_TRANSIT（司机提车在前、仓库出库在后，出库完成即进在途），回填 outbound_date（不得早于发运时间）；未提车返回 D0001；重复回传仅补记日志（幂等）；试用车直接返回 D0001「试用车任务无 WMS 出库交互」 |
| 7 | POST /drivers/sync | 狮桥 | 单条：司机对象；批量：司机对象数组或 `{drivers:[...]}`（≤200 条）。字段 `externalDriverId?`（第三方司机ID，推荐；传入时优先按其 UPSERT）, driverName*, phone*, idCard*, licenseNo, licenseType, licenseValidFrom, licenseValidTo, carrierId? / carrierIds? / externalCarrierId?；**兼容 snake_case 写法**（`name`/`driver_name`、`id_card`、`external_driver_id`、`carrier_id`、`carrier_ids` 等，camelCase 优先） | **按承运商逐份建档**：carrierIds 有 N 家就维护 N 份独立档案（匹配顺序 external_driver_id → 承运商内 external_driver_id → 承运商内 id_card）；未传承运商时沿用已有档案归属，仍无法确定则报错；source=2；自动保证司机登录账号存在（sys_account，account_type=DRIVER，按承运商隔离，不设密码、仅支持手机号验证码登录）；批量逐条独立事务，返回 `{total,success,created,updated,failed,results[]}` |
| 8 | POST /tracking/report（**已停用，兼容保留**） | 狮桥 | orderNo/taskNo（兼容 applyNo）, longitude*（-180~180）, latitude*（-90~90）, locationDesc?, speed?, reportTime?（缺省当前时间，不得晚于当前时间、不得早于上次上报） | 原推送模式：写 transport_track（transport_no=`SQ+yyyyMMdd+任务id补零4位`），**不改任务状态**；点位取数已改为 STP 定时拉取，本接口后续停用 |
| 8b | POST /shipping-tasks/exception | 狮桥 | requestNo*（外部请求编号，幂等键）, orderNo/taskNo（兼容 applyNo）, exceptionType*, delayDays*, reason*, reporter?, reportTime*, attachments? | STP 按 `YC+yyyyMMdd+6 位每日序列号` 自动生成 reportNo；重复 requestNo 返回首次结果；仅到达前状态可上报，返回 `{id, reportNo, requestNo, taskId, taskNo, exceptionType, delayDays, status, reportTime, version, idempotent}` |
| 9 | POST /shipping-tasks/accept | 承运商通用（狮桥/任意三方物流） | orderNo/taskNo（兼容 applyNo）；carrierId / externalCarrierId / carrierCode / carrierName；driverId / externalDriverId / phone；planPickupDate（任务尚无计划提车日期时必填）, transportNo, estimatedArriveTime（选填，司机预计到达；不传也成功，传了则校验格式写入 estimated_arrive_time）；新司机可传 driverName+phone+idCard+驾驶证有效期，按任务承运商自动建档并生成登录账号 | DISPATCHED→CARRIER_ACCEPTED，回填司机、承运单号、计划提车日期和司机预计到达时间；司机须启用且属于任务承运商；重复接单幂等补记 |
| 9b | POST /shipping-tasks/cancel-accept | 承运商通用 | orderNo/taskNo（兼容 applyNo）, cancelReason? | 仅 CARRIER_ACCEPTED→DISPATCHED；清除司机、承运单号、计划提车日期和预计到达时间；已是 DISPATCHED 时幂等返回 |
| 10 | POST /shipping-tasks/pickup | 承运商通用 | orderNo/taskNo（兼容 applyNo）, carrierName?, actualPickupDate?（实际提车时间=发运时间，YYYY-MM-DD HH:mm:ss，兼容仅日期；允许早于计划提车日期，不得晚于当前时间）, photos?:[](提车照片) | 整车 CRM 单：CARRIER_ACCEPTED→PICKED，回填 ship_time，待仓库出库。试用车：先记 PICKED，再在同一事务进入 IN_TRANSIT，不待 WMS。手工单维持提车后直接在途。重复回传仅补记日志 |
| 11 | POST /shipping-tasks/arrive | 承运商通用 | orderNo/taskNo（兼容 applyNo）, carrierName?, actualFreight?/mileage?/arriveTime?, photos?:[](到达照片，http(s) URL), vehicles?:[{vin*, actualFreight*}]（兼容，仅 1 台） | IN_TRANSIT→ARRIVED，回填 arrive_time 与实际运费/里程并生成待对账运费单（里程优先取回传值，否则继承 CRM 下发里程）；到达照片结构化写 status_log.photos；到达时间须晚于提车/出库时间且不得晚于当前时间；一车一单，VIN/金额须与任务一致 |
| 12 | POST /shipping-tasks/finish | 承运商通用 | orderNo/taskNo（兼容 applyNo）, carrierName?, photos?:[](交接照片，http(s) URL) | ARRIVED→FINISHED，回填 finish_time 并同步运费单；交接照片结构化写 status_log.photos；当前时间须晚于到达时间 |
| 13 | POST /esign/sign-status | CRM | esignId*, signStatus*（CRM 原文状态：未签署 / 深向-客户-待客户签署 / 深向-物流-待物流签署 / 深向-物流-完成签署 / 深向-物流-客户-待客户签署 / 深向-物流-客户-待物流签署 / 已完成签署） | **签署状态变更由 CRM 同步，全量透传原文**：仅「已完成签署」回填 sign_time，其余状态清空；一签多 VIN 时仅推进活跃明细行（已更换/已取消明细保持不变，STP 叠加态不可被 CRM 透传覆盖）；整签无活跃明细 → D0001；全量已是目标状态幂等成功 |

**点位拉取（替代原上报）**：STP 服务启动后按固定周期请求狮桥点位接口（`LQ_TRACKING_URL`；`LQ_TRACKING_INTERVAL_MS` 默认 300000），按订单号→任务单号→VIN 匹配任务，去重后写入 `transport_track` 供运输监控地图与轨迹使用；仅「在途」任务落库。联调可用 `POST /api/tracking/pull?from=&to=` 手动触发一次；未配置 `LQ_TRACKING_URL` 则定时任务不启用。

## 7. 前端工程结构与分工

```
frontend/
  package.json  vite.config.ts(代理/api→3000)  tsconfig.json  index.html(引 public/vendor/intl-tel-input)
  public/vendor/intl-tel-input/  (从旧 vendor 拷贝)
  src/
    main.ts  App.vue
    router/index.ts        # 全部路由+懒加载占位，页面阶段不改
    layouts/BasicLayout.vue # 侧边菜单+顶栏+面包屑
    stores/dictionary.ts session.ts
    services/http.ts carriers.ts drivers.ts tasks.ts tracking.ts freight.ts esigns.ts external.ts stats.ts
    types/api.ts
    components/  # StatusTag MoneyText PageTable DetailSection ConfirmAction PhoneInput(vendor包装) ChinaMap
    lib/china-map.js      # 旧文件原样拷贝，在途监控用
    utils/format.ts       # money/date/phone
    views/
      dashboard/          # 工作台       【页面组B】
      base/carriers/      # 承运商       【页面组A】
      base/drivers/       # 司机         【页面组A】
      dispatch/tasks/     # 发运任务     【页面组A】
      dispatch/tracking/  # 在途监控     【页面组B】
      settlement/freight/ # 结算管理     【页面组B】
      signatures/esigns/  # 电子签台账   【页面组B】
      simulator/          # 外部系统模拟 【页面组B】
```

菜单分组：工作台 / 基础数据（承运商、司机）/ 运输调度（发运任务、在途监控）/ 应付运费（结算管理）/ 电子签章（电子签台账）/ 演示（外部系统模拟）。

## 9. 必须保留的既有需求（用户已确认验收过的）

1. 任务单号系统自动生成（FY+yyyyMMdd+XXXX），CRM 下发不传
2. 派单弹窗：**线路参考价只读**（=计划运费，CRM 同步不可改）+ 派单备注（≤500 字，存 dispatch_record.remark）
3. 批量派单确认界面：任务清单（单号/客户/VIN/参考价）+ **参考价合计** + 批量备注 + 逐项成功/失败结果
4. 外部回调统一定位：apply_no 优先、task_no 兼容
5. 取消派单弹窗按 PRD 设计稿：标题带任务单号、当前状态快照、校验结果（绿✓/红✕）、取消原因下拉、补充说明、红字规则提示、红色警示按钮
6. 发运任务列表：发运地点/交付地址两列 + 计划提车日期/出库日期/发运时间/到达日期四列 + 承运商司机合并列 + 操作竖排
7. CRM 下发支持 remark 备注（≤500 字）落任务
8. 电子签按 VIN+发运申请号匹配任务
9. 承运商编码 CAR-XXX 自动生成、名称去重、停用拦截新派单
10. 司机姓名/身份证不可改；停用拦截新分派
