# 起终点与异常协同 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不实现手工建单的前提下，完成起终点编辑、最新地址派单、实际里程、独立异常费用、狮桥异常审批与准晚点公式改造。

**Architecture:** MySQL 保存计划与实际执行快照，Express 复用现有任务锁、版本和事务模式；狮桥到达与司机 H5 到达共用费用校验和里程计算服务。异常审批独立建表，不改变运输状态机。前端沿用 Naive UI、`can()` 权限和既有抽屉/弹窗模式。

**Tech Stack:** Vue 3、TypeScript、Naive UI、Node.js、Express、MySQL、node:test

---

### Task 1: 数据库与纯业务函数

**Files:**
- Modify: `database/schema.sql`
- Create: `database/migrations/20261113_route_exception.sql`
- Modify: `backend/src/services/taskEstimate.js`
- Create: `backend/src/services/taskActuals.js`
- Create: `backend/src/services/sqDispatch.js`

- [ ] **Step 1: 增加计划与实际执行字段**

`shipping_task` 增加 `actual_mileage`、实际起终点地址和坐标、到达位置描述、异常费用与描述；`freight_bill` 增加同名对账快照字段。新建 `transport_exception`，保存幂等编号、任务、申报信息、审批前后预测时间和审批结果。

- [ ] **Step 2: 将准晚点公式集中为可测试函数**

```js
function resolvePreparationDays(pickupArea, deliveryArea) {
  return pickupArea?.includes('合肥') && deliveryArea?.includes('临沂') ? 1 : 2
}

function calculatePredictedArriveTime(createTime, mileage, pickupArea, deliveryArea) {
  const transportHours = Number(mileage || 0) / 500 * 24
  return new Date(new Date(createTime).getTime() + (resolvePreparationDays(pickupArea, deliveryArea) * 24 + transportHours) * 3600000)
}
```

保留既有空里程回退，不修改 CRM 计划里程。

- [ ] **Step 3: 增加到达费用与坐标校验**

```js
function validateArrivalActuals({ longitude, latitude, exceptionFee, exceptionDesc }, requireLocation) {
  if (requireLocation && (!isValidLongitude(longitude) || !isValidLatitude(latitude))) {
    throw new Error('到达经度、纬度必填且必须合法')
  }
  const fee = Number(exceptionFee ?? 0)
  if (!Number.isFinite(fee) || fee < 0) throw new Error('异常费用不能小于 0')
  if (fee > 0 && !String(exceptionDesc || '').trim()) throw new Error('异常费用大于 0 时异常描述必填')
  return { exceptionFee: fee.toFixed(2), exceptionDesc: String(exceptionDesc || '').trim() || null }
}
```

- [ ] **Step 4: 统一狮桥派单报文读取最新任务行**

```js
function buildSQDispatchPayload(task, carrier) {
  return {
    taskNo: task.task_no,
    carrierNo: carrier.carrier_no,
    pickupArea: task.pickup_area,
    pickupAddress: task.pickup_address,
    pickupContact: task.pickup_contact,
    pickupPhone: task.pickup_phone,
    deliveryArea: task.delivery_area,
    deliveryAddress: task.delivery_address,
    receiverName: task.receiver_name,
    receiverPhone: task.receiver_phone,
  }
}
```

### Task 2: 待派单起终点编辑与最新地址派单

**Files:**
- Modify: `backend/src/routes/shippingTasks.js`
- Modify: `backend/src/services/access.js`
- Create: `frontend/src/views/dispatch/tasks/TaskRouteEditModal.vue`
- Modify: `frontend/src/views/dispatch/tasks/TaskDetailDrawer.vue`
- Modify: `frontend/src/services/tasks.ts`
- Modify: `frontend/src/types/api.ts`
- Modify: `frontend/src/views/system/roles/index.vue`

- [ ] **Step 1: 编写任务编辑接口**

新增 `PUT /shipping-tasks/:id/route`，在事务中执行 `lockTask`，仅允许 `WAIT_DISPATCH`，校验 `version` 和必填地址；地址变化时清除旧坐标并尝试重新解析，写入修改前后值和状态日志。

- [ ] **Step 2: 派单统一使用锁内最新行**

派单、批量派单和改派使用 `buildSQDispatchPayload(task, carrier)`，不得从请求体或列表缓存接收起终点。取消后重新派单仍经过同一构造函数。

- [ ] **Step 3: 增加编辑权限与前端弹窗**

新增 `tasks:edit-route`，详情抽屉仅对待派单且 `can('tasks:edit-route')` 时显示入口。弹窗提交最新 `version`，版本冲突保留填写内容并提示刷新。

- [ ] **Step 4: 验证后端语法与前端类型**

Run: `node --check backend/src/routes/shippingTasks.js && npm --prefix frontend run type-check`
Expected: 两个命令均退出 0。

### Task 3: 到达坐标、实际里程与独立异常费用

**Files:**
- Modify: `backend/src/routes/external.js`
- Modify: `backend/src/routes/portalDriver.js`
- Modify: `backend/src/services/taskFlow.js`
- Modify: `backend/src/services/amapRoute.js`
- Modify: `backend/src/routes/freightBills.js`
- Modify: `frontend/src/views/portal/driver/TaskDetail.vue`
- Modify: `frontend/src/services/portal.ts`
- Modify: `frontend/src/views/settlement/freight/index.vue`
- Modify: `frontend/src/services/freight.ts`

- [ ] **Step 1: 狮桥到达强制坐标**

在 `runStatusAction` 的 `ARRIVE` 分支调用 `validateArrivalActuals(..., true)`，校验失败在写状态、轨迹和运费单之前返回 400。H5 保持兼容，未拍板前不强制浏览器定位。

- [ ] **Step 2: 计算并保存实际里程**

实际起点取任务锁内最新 `pickup_area + pickup_address` 及其坐标；缺少起点坐标时调用高德地址解析。实际终点取本次狮桥到达坐标。高德失败只将实际里程置空，不阻断坐标合法的到达。

- [ ] **Step 3: 运费单保存独立金额**

```js
const exceptionFee = Number(payload.exceptionFee ?? 0).toFixed(2)
const payableFreight = (Number(payload.actualFreight || 0) + Number(exceptionFee)).toFixed(2)
```

`actual_freight` 与 `exception_fee` 分列保存，页面和导出按两列及合计展示，不用异常费用覆盖实际运费。

- [ ] **Step 4: 司机 H5 与运费单页面增加字段**

到达表单增加异常费用、异常描述，移除手填里程对实际里程的覆盖；任务详情和运费单展示计划里程、实际里程、异常费用与异常描述。

### Task 4: 狮桥异常上报与 STP 审批

**Files:**
- Modify: `backend/src/routes/external.js`
- Create: `backend/src/routes/transportExceptions.js`
- Modify: `backend/src/routes/index.js`
- Modify: `backend/src/services/access.js`
- Create: `frontend/src/views/dispatch/exceptions/index.vue`
- Create: `frontend/src/services/exceptions.ts`
- Modify: `frontend/src/router/index.ts`
- Modify: `frontend/src/layouts/BasicLayout.vue`
- Modify: `frontend/src/views/system/roles/index.vue`

- [ ] **Step 1: 新增狮桥幂等上报**

按 `reportNo` 查询既有记录，重复上报返回首次结果；任务不存在或已完结返回业务错误。新记录状态为 `PENDING`。

- [ ] **Step 2: 新增审批接口**

`POST /transport-exceptions/:id/review` 在事务中锁异常和任务。通过时按当前预测到达时间＋本次申报延期天数计算 `approvedArriveTime`，保存审批前 `predicted_arrive_time` 与核准后时间，不接收客户端人工传值；驳回仅保存审批意见。

- [ ] **Step 3: 新增异常审批页面**

列表提供任务单号、异常类型、审批状态、上报时间筛选，默认 20 条/页；待审批可打开审批弹窗，其余状态只读。新增 `exceptions:review` 权限和菜单。

### Task 5: 最小自动化测试与回归

**Files:**
- Create: `backend/tests/taskEstimate.test.js`
- Create: `backend/tests/taskActuals.test.js`
- Create: `backend/tests/sqDispatch.test.js`

- [ ] **Step 1: 覆盖公式、坐标、费用和最新地址报文**

```js
const test = require('node:test')
const assert = require('node:assert/strict')
const { validateArrivalActuals } = require('../src/services/taskActuals')

test('狮桥到达缺少坐标时拒绝', () => {
  assert.throws(() => validateArrivalActuals({}, true), /经度、纬度必填/)
})

test('异常费用大于零时描述必填', () => {
  assert.throws(() => validateArrivalActuals({ longitude: 117, latitude: 31, exceptionFee: 20 }, true), /异常描述必填/)
})
```

补测合肥—临沂 1 天、其他路线 2 天、500km/天换算，以及派单报文始终使用传入最新任务行地址。

- [ ] **Step 2: 运行后端测试与语法检查**

Run: `node --test backend/tests/*.test.js && node --check backend/src/routes/external.js && node --check backend/src/routes/transportExceptions.js`
Expected: 全部测试 PASS，语法检查退出 0。

- [ ] **Step 3: 运行前端类型检查**

Run: `npm --prefix frontend run type-check`
Expected: 退出 0，无 TypeScript 错误。
