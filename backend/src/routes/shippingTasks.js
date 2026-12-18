/**
 * 运输调度 - 发运任务（契约 5.4）
 * 状态机（司机先办提车、仓库后出库，出库完成即进在途）：
 *   WAIT_DISPATCH → DISPATCHED → CARRIER_ACCEPTED → PICKED → OUTBOUND → IN_TRANSIT → ARRIVED → FINISHED
 *   WAIT_DISPATCH → CANCELLED（CRM 取消）；DISPATCHED → WAIT_DISPATCH（取消派单）；DISPATCHED → DISPATCHED（改派）
 * 版本控制：派单/取消派单/改派必须携带 version，不匹配返回 D0001「任务状态已变化，请刷新后重试」
 */
const { Router } = require('express');
const { query, withTransaction, nextSeq } = require('../db');
const {
  wrap, ok, errParam, errBiz, errDup, errState, errNotFound,
  pageOf, pageData, queryOf, cutStr, assertPhone, assertAmount,
  applyTaskScope: applyTypeScope, assertTaskInScope,
} = require('../helpers');
const { geocodeAddress, suggestAddresses, drivingDistanceKm, fullAddress } = require('../services/amapRoute');
const { buildSQDispatchPayload } = require('../services/sqDispatch');
const { sendXlsx, text, dateOnly, dateTime } = require('../exporter');
const { withStatusLogNames } = require('../services/taskFlow');
const { refreshRemainingMinutes, predictedArriveTime, systemEstimatedArriveTime, shanghaiNowText, timelinessSql, TIMELINESS_LABELS, scheduleRemainingRefresh } = require('../services/taskEstimate');
const { createManualTasks, parseExpected } = require('../services/manualTaskCreate');
const { batchDispatchSkipReason, shouldSyncDestination, chooseRouteMileage } = require('../services/taskOrigin');
const { calcCarrierPlanFreight, calcDefaultPlanFreight } = require('../freightCalc');
const { logRequestOperation } = require('../services/operationLogger');

const router = Router();

const CANCEL_REASONS = ['承运商无法履约', '调度调整', '其他']; // 取消派单原因枚举（契约 5.1）
const TASK_WRITE_ALIASES = {
  taskId: 'task_id',
  taskIds: 'task_ids',
  carrierId: 'carrier_id',
  externalCarrierId: 'external_carrier_id',
  cancelReason: 'reason',
};

const PRE_PICKUP_ROUTE_EDIT_STATUSES = new Set(['WAIT_DISPATCH', 'DISPATCHED', 'CARRIER_ACCEPTED']);
/** 2026-12-18 v1.1 口径：提车后不可编辑起终点，实际终点以承运商上传为准 */
const POST_PICKUP_DEST_EDIT_STATUSES = new Set();

/** 按状态计算前端可用操作（契约 3.1 版本控制节） */
function allowedActions(taskOrStatus) {
  const status = typeof taskOrStatus === 'string' ? taskOrStatus : taskOrStatus?.status;
  const source = typeof taskOrStatus === 'string' ? '' : taskOrStatus?.task_source;
  const actions = [];
  if (status === 'WAIT_DISPATCH') actions.push('DISPATCH', 'BATCH_DISPATCH');
  if (PRE_PICKUP_ROUTE_EDIT_STATUSES.has(status)) actions.push('EDIT_ROUTE');
  if (POST_PICKUP_DEST_EDIT_STATUSES.has(status)) actions.push('EDIT_DELIVERY');
  if (status === 'WAIT_DISPATCH' && source === 'MANUAL') actions.push('CANCEL_TASK', 'EDIT_TASK');
  if (status === 'DISPATCHED') actions.push('CANCEL_DISPATCH', 'REASSIGN');
  if (status === 'IN_TRANSIT') actions.push('ABNORMAL_END');
  return actions;
}

/** 写任务状态流转日志（from_status 初始为 NULL；source: STP/CRM/SQ/WMS） */
async function writeStatusLog(conn, { taskId, taskNo, fromStatus, toStatus, source, operator, remark }) {
  await conn.query(
    `INSERT INTO task_status_log (task_id, task_no, from_status, to_status, source, operator, remark, create_name, update_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [taskId, taskNo, fromStatus, toStatus, source, operator, cutStr(remark, 255), operator, operator]
  );
}

/** 写派单/改派/取消派单记录 */
async function writeDispatchRecord(conn, { taskId, taskNo, action, carrierId, batchNo, dispatchPerson, cancelReason, remark }) {
  await conn.query(
    `INSERT INTO dispatch_record (task_id, task_no, action, carrier_id, batch_no, dispatch_person, dispatch_time, cancel_reason, remark, create_name, update_name)
     VALUES (?, ?, ?, ?, ?, ?, NOW(), ?, ?, ?, ?)`,
    [taskId, taskNo, action, carrierId ?? null, batchNo ?? null, dispatchPerson, cancelReason ?? null, cutStr(remark, 500), dispatchPerson, dispatchPerson]
  );
}

/** 事务内锁定任务行（悲观锁 + 乐观锁双保险），返回最新任务数据 */
async function lockTask(conn, taskId) {
  const [rows] = await conn.query('SELECT * FROM shipping_task WHERE id = ? AND deleted = 0 FOR UPDATE', [Number(taskId)]);
  if (!rows.length) throw errNotFound('任务不存在');
  return rows[0];
}

/** 乐观锁版本校验：不携带或与当前版本不一致 -> D0001 任务状态已变化，请刷新后重试 */
function assertVersion(task, version) {
  if (version === undefined || version === null || version === '') throw errParam('请携带任务版本号 version');
  const v = Number(version);
  if (!Number.isInteger(v) || v < 0) throw errParam('版本号 version 格式不正确');
  if (Number(task.version) !== v) throw errState('任务状态已变化，请刷新后重试');
}

/** 承运商定位：carrier_id（STP 内部ID）优先，其次 external_carrier_id（第三方承运商ID）；校验存在且合作中 */
async function resolveCarrierDispatchable(conn, { carrierId, externalCarrierId }) {
  const hasInternal = carrierId !== undefined && carrierId !== null && carrierId !== '';
  const extId = String(externalCarrierId ?? '').trim();
  let rows = [];
  if (hasInternal) {
    [rows] = await conn.query('SELECT * FROM carrier WHERE id = ? AND deleted = 0', [Number(carrierId)]);
    if (!rows.length) throw errNotFound(`承运商不存在（ID: ${carrierId}）`);
  } else if (extId) {
    [rows] = await conn.query('SELECT * FROM carrier WHERE external_carrier_id = ? AND deleted = 0', [extId]);
    if (!rows.length) throw errNotFound(`第三方承运商ID ${extId} 对应的承运商不存在`);
  } else {
    throw errParam('请选择承运商（carrier_id）或提供第三方承运商ID（external_carrier_id）');
  }
  if (Number(rows[0].status) !== 1) throw errBiz(`承运商「${rows[0].carrier_name}」已停用，不可被派单`);
  return rows[0];
}

// ============ 列表 / 导出共用筛选（契约 5.4） ============
const { verifyToken } = require('../services/security');
const { loadAccess, applyTaskScope, requireAuthAccess, requirePerm } = require('../services/access');

function authPayloadOf(req) {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  return verifyToken(token);
}

async function accessOf(req) {
  const payload = authPayloadOf(req);
  if (!payload?.sub || payload.type === 'DRIVER') return null;
  return loadAccess(payload.sub);
}

function operatorNameOf(req) {
  return cutStr(String(authPayloadOf(req)?.name || '').trim(), 64) || '系统管理员';
}

const TASK_QUERY_ALIASES = {
  taskNo: 'task_no',
  applyNo: 'apply_no',
  orderNo: 'order_no',
  customerName: 'customer_name',
  carrierId: 'carrier_id',
  planPickupDateStart: 'plan_pickup_start',
  planPickupDateEnd: 'plan_pickup_end',
  startTime: 'start_date',
  endTime: 'end_date',
  timeliness: 'timeliness',
  taskSource: 'task_source',
  taskType: 'task_type',
};
const TASK_STATUS_BY_CODE = {
  1: 'WAIT_DISPATCH',
  2: 'DISPATCHED',
  3: 'CARRIER_ACCEPTED',
  4: 'PICKED',
  5: 'OUTBOUND',
  6: 'IN_TRANSIT',
  7: 'ARRIVED',
  8: 'FINISHED',
  9: 'CANCELLED',
  10: 'TERMINATING',
  11: 'ABNORMAL_END',
};

function taskQuery(req) {
  const q = queryOf(req, TASK_QUERY_ALIASES);
  if (q.status !== undefined && q.status !== '' && Number.isFinite(Number(q.status))) {
    q.status = TASK_STATUS_BY_CODE[Number(q.status)] ?? q.status;
  }
  return q;
}

function taskWhere(q, access, nowText, req) {
  const { task_no = '', apply_no = '', order_no = '', vin = '', customer_name = '', status = '', carrier_id = '', start_date = '', end_date = '', plan_pickup_start = '', plan_pickup_end = '', timeliness = '', task_source = '', task_type = '' } = q;
  const where = ['t.deleted = 0'];
  const params = [];
  applyTaskScope(where, params, access);
  applyTypeScope(req, where, params, 't');
  if (task_no) where.push('t.task_no LIKE ?'), params.push(`%${task_no}%`);
  if (apply_no) where.push('t.apply_no LIKE ?'), params.push(`%${apply_no}%`);
  if (order_no) where.push('t.order_no LIKE ?'), params.push(`%${order_no}%`);
  if (vin) {
    where.push('EXISTS (SELECT 1 FROM shipping_task_vehicle v WHERE v.task_id = t.id AND v.deleted = 0 AND v.vin LIKE ?)');
    params.push(`%${vin}%`);
  }
  if (customer_name) where.push('t.customer_name LIKE ?'), params.push(`%${customer_name}%`);
  if (status) where.push('t.status = ?'), params.push(status);
  if (task_source) {
    if (!['CRM', 'MANUAL', 'VDM'].includes(task_source)) throw errParam('任务来源筛选值不正确');
    where.push('t.task_source = ?'), params.push(task_source);
  }
  if (task_type) {
    if (!['DELIVERY', 'TRIAL', 'VALIDATION'].includes(task_type)) throw errParam('业务类型筛选值不正确');
    where.push('t.task_type = ?'), params.push(task_type);
  }
  if (carrier_id) where.push('t.carrier_id = ?'), params.push(Number(carrier_id));
  if (start_date) where.push('t.create_time >= ?'), params.push(`${start_date} 00:00:00`);
  if (end_date) where.push('t.create_time <= ?'), params.push(`${end_date} 23:59:59`);
  if (plan_pickup_start) where.push('t.plan_pickup_date >= ?'), params.push(plan_pickup_start);
  if (plan_pickup_end) where.push('t.plan_pickup_date <= ?'), params.push(plan_pickup_end);
  if (timeliness) {
    if (!TIMELINESS_LABELS[timeliness]) throw errParam('准点情况筛选值不正确');
    where.push(`${timelinessSql(nowText)} = ?`);
    params.push(timeliness);
  }
  return { whereSql: `WHERE ${where.join(' AND ')}`, params };
}

function taskSelect(nowText) {
  return `
  SELECT t.id, t.task_no, t.apply_no, t.order_no, t.transport_no, t.customer_name,
         (SELECT GROUP_CONCAT(v.vin ORDER BY v.id SEPARATOR '、') FROM shipping_task_vehicle v WHERE v.task_id = t.id AND v.deleted = 0) AS vins,
         (SELECT GROUP_CONCAT(v.vehicle_model ORDER BY v.id SEPARATOR '、') FROM shipping_task_vehicle v WHERE v.task_id = t.id AND v.deleted = 0) AS vehicle_models,
         t.ship_location, t.pickup_address, t.start_longitude, t.start_latitude, t.end_longitude, t.end_latitude,
         t.delivery_address, t.plan_freight, t.crm_plan_freight, t.mileage, t.route_mileage, t.endpoints_changed, t.actual_mileage, t.carrier_reported_mileage, c.carrier_name, d.driver_name,
         t.plan_pickup_date, t.estimated_arrive_time, t.system_estimated_arrive_time, t.outbound_date, t.ship_time, t.arrive_time, t.finish_time, t.cancel_time,
         t.predicted_arrive_time, t.remaining_minutes, t.delay_minutes,
         t.status, t.task_source, t.task_type, t.need_esign, t.create_time, t.version,
         ${timelinessSql(nowText)} AS timeliness
  FROM shipping_task t
  LEFT JOIN carrier c ON c.id = t.carrier_id
  LEFT JOIN driver d ON d.id = t.driver_id`;
}

const TASK_STATUS_LABELS = {
  WAIT_DISPATCH: '待派单',
  DISPATCHED: '已派单',
  CARRIER_ACCEPTED: '承运商已接单',
  OUTBOUND: '已出库',
  PICKED: '已提车',
  IN_TRANSIT: '在途',
  ARRIVED: '已到达',
  FINISHED: '已完结',
  CANCELLED: '已取消',
  TERMINATING: '终止确认中',
  ABNORMAL_END: '异常结束',
};

/** 导出列（与列表展示一致） */
const TASK_EXPORT_COLUMNS = [
  { header: '任务单号', value: (r) => r.task_no, width: 20 },
  { header: '任务来源', value: (r) => (r.task_source === 'MANUAL' ? '手工' : r.task_source === 'VDM' ? 'VDM' : 'CRM'), width: 12 },
  { header: '业务类型', value: (r) => (r.task_type === 'TRIAL' ? '试用车' : r.task_type === 'VALIDATION' ? '验证车' : '整车销售'), width: 12 },
  { header: '发运申请号', value: (r) => text(r.apply_no, '—'), width: 20 },
  { header: '客户名称', value: (r) => text(r.customer_name), width: 20 },
  { header: '发运地点', value: (r) => text(r.ship_location), width: 20 },
  { header: '交付地区', value: (r) => text(r.delivery_address), width: 34 },
  { header: '承运商', value: (r) => text(r.carrier_name), width: 24 },
  { header: '司机', value: (r) => text(r.driver_name), width: 12 },
  { header: '任务状态', value: (r) => TASK_STATUS_LABELS[r.status] || r.status, width: 14 },
  { header: '电子签', value: (r) => (Number(r.need_esign) === 0 ? '免创建' : '需要'), width: 12 },
  { header: '系统运费（元）', value: (r) => r.plan_freight, type: 'number', width: 16 },
  { header: '创建时间', value: (r) => dateTime(r.create_time), width: 18 },
  { header: '计划提车日期', value: (r) => dateOnly(r.plan_pickup_date), width: 14 },
  { header: '司机提车时间', value: (r) => dateTime(r.ship_time), width: 18 },
  { header: '出库日期', value: (r) => dateTime(r.outbound_date), width: 18 },
  { header: '到达时间', value: (r) => dateTime(r.arrive_time), width: 18 },
  { header: '完结时间', value: (r) => dateTime(r.finish_time), width: 18 },
  { header: '取消时间', value: (r) => dateTime(r.cancel_time), width: 18 },
  { header: '订单号', value: (r) => text(r.order_no), width: 20 },
  { header: 'VIN', value: (r) => text(r.vins), width: 22 },
  { header: '系统里程（km）', value: (r) => r.route_mileage, type: 'number', width: 16 },
  { header: '实测里程（km）', value: (r) => r.actual_mileage, type: 'number', width: 14 },
  { header: '承运商申报里程（km）', value: (r) => r.carrier_reported_mileage, type: 'number', width: 18 },
  { header: '准点情况', value: (r) => TIMELINESS_LABELS[r.timeliness] || '-', width: 12 },
  { header: '延期时间', value: (r) => r.delay_minutes, type: 'number', width: 12 },
];

// ============ 列表：多条件筛选（契约 5.4） ============
async function listTasks(req, res) {
  const access = await requirePerm(req, 'tasks:view');
  const q = taskQuery(req);
  const { page, size, offset } = pageOf(q);
  const nowText = shanghaiNowText();
  const { whereSql, params } = taskWhere(q, access, nowText, req);

  const totalRows = await query(`SELECT COUNT(*) AS n FROM shipping_task t ${whereSql}`, params);
  const list = await query(
    `${taskSelect(nowText)}
     ${whereSql}
     ORDER BY t.create_time DESC, t.id DESC
     LIMIT ? OFFSET ?`,
    [...params, size, offset]
  );
  ok(res, pageData(list, Number(totalRows[0].n), page, size));
}
router.get('/', wrap(listTasks));
router.post('/queryPage', wrap(listTasks));

// ============ 导出：按当前筛选条件导出全部（不分页） ============
async function exportTasks(req, res) {
  const access = await requirePerm(req, 'tasks:export');
  const nowText = shanghaiNowText();
  const { whereSql, params } = taskWhere(taskQuery(req), access, nowText, req);
  const rows = await query(
    `${taskSelect(nowText)}
     ${whereSql}
     ORDER BY t.create_time DESC, t.id DESC
     LIMIT 50000`,
    params
  );
  sendXlsx(res, { prefix: '发运任务', sheetName: '发运任务', columns: TASK_EXPORT_COLUMNS, rows });
}
router.get('/export', wrap(exportTasks));
router.post('/export', wrap(exportTasks));

router.get('/address-suggestions', wrap(async (req, res) => {
  await requireAuthAccess(req);
  const keyword = String(req.query.keyword ?? '').trim();
  if (!keyword) throw errParam('请输入详细地址关键词');
  if (keyword.length > 100) throw errParam('详细地址关键词不能超过 100 字');
  const city = String(req.query.city ?? '').trim();
  if (city.length > 32) throw errParam('城市限定条件不能超过 32 字');
  const limit = Number(req.query.limit ?? 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw errParam('返回条数 limit 必须为 1-20 的整数');

  const list = await suggestAddresses(keyword, { city, limit });
  if (list === null) throw errBiz('地址联想服务暂不可用，请手动选择省市区');
  ok(res, { list, total: list.length });
}));

// ============ 详情：head + 车辆 + 派单记录 + 状态日志 + 轨迹 + 电子签 ============
router.get('/:id', wrap(async (req, res) => {
  await requirePerm(req, 'tasks:view');
  const id = Number(req.params.id);
  const nowText = shanghaiNowText();
  const detailWhere = ['t.id = ?', 't.deleted = 0'];
  const detailParams = [id];
  applyTypeScope(req, detailWhere, detailParams, 't');
  const [task] = await query(
    `SELECT t.*, c.carrier_name, c.carrier_code, d.driver_name, d.phone AS driver_phone, d.license_no AS driver_license_no,
            ${timelinessSql(nowText)} AS timeliness
     FROM shipping_task t
     LEFT JOIN carrier c ON c.id = t.carrier_id
     LEFT JOIN driver d ON d.id = t.driver_id
     WHERE ${detailWhere.join(' AND ')}`,
    detailParams
  );
  if (!task) throw errNotFound('任务不存在');
  if ((task.route_mileage === null || task.route_mileage === undefined) && task.mileage !== null && task.mileage !== undefined) {
    task.route_mileage = task.mileage;
    query('UPDATE shipping_task SET route_mileage = mileage WHERE id = ? AND deleted = 0 AND route_mileage IS NULL', [id])
      .catch((error) => console.error(`[路线预算里程] 任务 ${id} 回填失败：${error.message}`));
  }

  const [vehicles, dispatchRecords, statusLogs, tracks, esigns] = await Promise.all([
    query('SELECT * FROM shipping_task_vehicle WHERE task_id = ? AND deleted = 0 ORDER BY id', [id]),
    query(
      `SELECT dr.*, c.carrier_name
       FROM dispatch_record dr
       LEFT JOIN carrier c ON c.id = dr.carrier_id
       WHERE dr.task_id = ? AND dr.deleted = 0 ORDER BY dr.dispatch_time, dr.id`,
      [id]
    ),
    query('SELECT * FROM task_status_log WHERE task_id = ? AND deleted = 0 ORDER BY create_time, id', [id]),
    query('SELECT * FROM transport_track WHERE task_id = ? AND deleted = 0 ORDER BY report_time, id', [id]),
    query('SELECT * FROM esign_record WHERE task_id = ? AND deleted = 0 ORDER BY initiate_time, id', [id]),
  ]);

  try {
    const lastTrack = tracks.length ? tracks[tracks.length - 1] : null;
    task.remaining_minutes = await refreshRemainingMinutes(task, lastTrack);
  } catch (error) {
    console.error(`[预计剩余时间] 任务 ${task.id} 详情刷新失败：${error.message}`);
  }

  ok(res, {
    task,
    vehicles,
    dispatchRecords,
    statusLogs: withStatusLogNames(statusLogs),
    tracks,
    esigns,
    allowedActions: allowedActions(task),
  });
}));

function routeText(value, label, max, required = false) {
  const textValue = String(value ?? '').trim();
  if (required && !textValue) throw errParam(`${label}必填`);
  if (textValue.length > max) throw errParam(`${label}不能超过 ${max} 字`);
  return textValue || null;
}

function routeArea(value, label) {
  const textValue = routeText(value, label, 128, true);
  const normalized = textValue.split(/[|｜/／>＞、]+/).map((part) => part.trim()).filter(Boolean).join('|');
  if (!normalized) throw errParam(`${label}必填`);
  return normalized;
}

/** 省市区比较忽略分隔符。「江苏省苏州市」和「江苏省|苏州市」是同一地区。 */
function areaKey(value) {
  return String(value || '').split(/[|｜/／>＞、\s]+/).map((part) => part.trim()).filter(Boolean).join('');
}

function areasEqual(left, right) {
  return areaKey(left) === areaKey(right);
}

function coordinatePair(lng, lat) {
  if (lng == null || lng === '' || lat == null || lat === '') return null;
  const a = Number(lng);
  const b = Number(lat);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return [a, b];
}

/** 起终点变更后的坐标/路线里程/预测到达重算（route 编辑与手工单编辑共用，保证口径一致）
 *  已派单过（有原派单时间）时起算时间不变，按原派单时间 + 新系统里程重算预测到达时间；
 *  从未派过单的待派单任务预测到达时间保持空，待派单时再生成。
 */
async function recalcRoute(conn, task, after, { pickupChanged, deliveryChanged }) {
  let start = coordinatePair(task.start_longitude, task.start_latitude);
  let end = coordinatePair(task.end_longitude, task.end_latitude);
  let routeMileage = task.route_mileage === null || task.route_mileage === undefined
    ? null : Number(task.route_mileage);
  if (pickupChanged || deliveryChanged) {
    const [startCoordinate, endCoordinate] = await Promise.all([
      pickupChanged || !start ? geocodeAddress(fullAddress(after.pickupArea, after.pickupAddress)) : null,
      deliveryChanged || !end ? geocodeAddress(fullAddress(after.deliveryArea, after.deliveryAddress)) : null,
    ]);
    if (pickupChanged || !start) start = startCoordinate;
    if (deliveryChanged || !end) end = endCoordinate;
    if (!start) throw errBiz('提车地址无法解析，请检查省市区与详细地址后重试');
    if (!end) throw errBiz('交付地址无法解析，请检查省市区与详细地址后重试');
    routeMileage = await drivingDistanceKm(start.join(','), end.join(','));
    if (!Number.isFinite(routeMileage) || routeMileage <= 0) {
      throw errBiz('暂时无法根据最新起终点计算路线里程，请检查地址或稍后重试');
    }
  }
  let predicted = task.predicted_arrive_time;
  if (pickupChanged || deliveryChanged) {
    const [dispRows] = await conn.query(
      `SELECT dispatch_time FROM dispatch_record
        WHERE task_id = ? AND action = 'DISPATCH' AND deleted = 0
        ORDER BY dispatch_time DESC, id DESC LIMIT 1`,
      [task.id],
    );
    const dispatchTime = dispRows[0]?.dispatch_time || (task.status !== 'WAIT_DISPATCH' ? task.create_time : null);
    predicted = dispatchTime ? predictedArriveTime(dispatchTime, routeMileage ?? task.mileage) : null;
  }
  return { start, end, routeMileage, predicted };
}

/** 同一申请号里，待派单任务的终点跟着本次编辑一起改。已派单及之后不动。 */
async function syncSiblingDestinations(conn, source, destination, operator = '系统管理员', req) {
  if (!source.apply_no) return 0;
  const [siblings] = await conn.query(
    `SELECT * FROM shipping_task
      WHERE apply_no = ? AND id <> ? AND deleted = 0 AND status = 'WAIT_DISPATCH'
      FOR UPDATE`,
    [source.apply_no, source.id],
  );
  const ids = [];
  for (const sibling of siblings) {
    if (!shouldSyncDestination(source, sibling)) continue;
    if (req) assertTaskInScope(req, sibling);
    let start = coordinatePair(sibling.start_longitude, sibling.start_latitude);
    if (!start) {
      start = await geocodeAddress(fullAddress(sibling.pickup_area, sibling.pickup_address, sibling.ship_location));
    }
    if (!start) throw errBiz(`同申请任务 ${sibling.task_no} 的提车地址无法解析，终点未保存`);
    if (!destination.end) throw errBiz('交付地址无法解析，请检查省市区与详细地址后重试');
    const driven = await drivingDistanceKm(start.join(','), destination.end.join(','));
    const routeMileage = chooseRouteMileage(driven, sibling.mileage);
    if (routeMileage == null) throw errBiz(`暂时无法计算同申请任务 ${sibling.task_no} 的路线里程，终点未保存`);
    const predicted = null;
    const estimatedFreight = (await calcDefaultPlanFreight(routeMileage, conn))?.plan_freight ?? sibling.plan_freight;
    await conn.query(
      `UPDATE shipping_task
          SET delivery_area = ?, delivery_address = ?, receiver_name = ?, receiver_phone = ?,
              end_longitude = ?, end_latitude = ?, route_mileage = ?, predicted_arrive_time = ?, plan_freight = ?,
              endpoints_changed = 1, version = version + 1, update_name = ?
        WHERE id = ? AND version = ?`,
      [
        destination.deliveryArea, destination.deliveryAddress, destination.receiverName, destination.receiverPhone,
        destination.end[0], destination.end[1], routeMileage, predicted, estimatedFreight,
        operator, sibling.id, sibling.version,
      ],
    );
    await conn.query(
      'UPDATE shipping_task_vehicle SET plan_freight = ?, update_name = ? WHERE task_id = ? AND deleted = 0',
      [estimatedFreight, operator, sibling.id],
    );
    await writeStatusLog(conn, {
      taskId: sibling.id,
      taskNo: sibling.task_no,
      fromStatus: 'WAIT_DISPATCH',
      toStatus: 'WAIT_DISPATCH',
      source: 'STP',
      operator,
      remark: `同申请 ${source.task_no} 修改终点，待派单任务同步为 ${destination.deliveryAddress}`,
    });
    ids.push(sibling.id);
  }
  return ids;
}

router.put('/:id/route', wrap(async (req, res) => {
  const access = await requirePerm(req, 'tasks:edit-route');
  const operator = access.accountName || operatorNameOf(req);
  const taskId = Number(req.params.id);
  const b = req.body || {};
  const section = String(b.section || 'all');
  if (!['pickup', 'delivery', 'all'].includes(section)) throw errParam('编辑类型必须为 pickup 或 delivery');
  const sectionLabel = section === 'pickup' ? '起点' : section === 'delivery' ? '终点' : '起终点';

  const result = await withTransaction(async (conn) => {
    const task = await lockTask(conn, taskId);
    assertTaskInScope(req, task);
    assertVersion(task, b.version);
    const canEditAll = PRE_PICKUP_ROUTE_EDIT_STATUSES.has(task.status);
    if (!canEditAll) {
      throw errState('仅提车前（待派单 / 已派单 / 承运商已接单）支持编辑起终点，提车后实际终点以承运商上传为准');
    }

    const editPickup = section !== 'delivery';
    const editDelivery = section !== 'pickup';
    const pickupArea = editPickup ? routeArea(b.pickupArea ?? b.pickup_area, '提车地区') : task.pickup_area;
    const pickupAddress = editPickup
      ? routeText(b.pickupAddress ?? b.pickup_address, '提车详细地址', 255, true)
      : task.pickup_address;
    const deliveryArea = editDelivery ? routeArea(b.deliveryArea ?? b.delivery_area, '交付地区') : task.delivery_area;
    const deliveryAddress = editDelivery
      ? routeText(b.deliveryAddress ?? b.delivery_address, '交付详细地址', 255, true)
      : task.delivery_address;
    const pickupContact = editPickup
      ? routeText(b.pickupContact ?? b.pickup_contact, '提车联系人', 64, true)
      : task.pickup_contact;
    const receiverName = editDelivery
      ? routeText(b.receiverName ?? b.receiver_name, '接车联系人', 64, true)
      : task.receiver_name;
    const pickupPhone = editPickup
      ? assertPhone(b.pickupPhone ?? b.pickup_phone, { label: '提车联系电话', required: true })
      : task.pickup_phone;
    const receiverPhone = editDelivery
      ? assertPhone(b.receiverPhone ?? b.receiver_phone, { label: '接车人联系电话', required: true })
      : task.receiver_phone;

    const pickupChanged = editPickup && (!areasEqual(pickupArea, task.pickup_area) || pickupAddress !== (task.pickup_address || ''));
    const deliveryChanged = editDelivery && (!areasEqual(deliveryArea, task.delivery_area) || deliveryAddress !== (task.delivery_address || ''));
    const { start, end, routeMileage, predicted } = await recalcRoute(
      conn,
      task,
      { pickupArea, pickupAddress, deliveryArea, deliveryAddress },
      { pickupChanged, deliveryChanged },
    );
    const after = {
      pickupArea, pickupAddress, pickupContact, pickupPhone,
      deliveryArea, deliveryAddress, receiverName, receiverPhone,
    };
    const before = {
      pickupArea: task.pickup_area,
      pickupAddress: task.pickup_address,
      pickupContact: task.pickup_contact,
      pickupPhone: task.pickup_phone,
      deliveryArea: task.delivery_area,
      deliveryAddress: task.delivery_address,
      receiverName: task.receiver_name,
      receiverPhone: task.receiver_phone,
    };

    const shipLocation = editPickup ? (pickupAddress || task.ship_location) : task.ship_location;
    // 起终点变化后：已派单/提车后按承运商阶梯重算计划运费，待派单按默认阶梯重算；CRM 计划运费(crm_plan_freight)保持不变。
    let estimatedFreight = task.plan_freight;
    if (pickupChanged || deliveryChanged) {
      const recalc = task.carrier_id
        ? await calcCarrierPlanFreight(task.carrier_id, routeMileage, conn)
        : await calcDefaultPlanFreight(routeMileage, conn);
      estimatedFreight = recalc?.plan_freight ?? task.plan_freight;
    }
    await conn.query(
      `UPDATE shipping_task
          SET pickup_area = ?, pickup_address = ?, pickup_contact = ?, pickup_phone = ?,
              ship_location = ?,
              delivery_area = ?, delivery_address = ?, receiver_name = ?, receiver_phone = ?,
              start_longitude = ?, start_latitude = ?, end_longitude = ?, end_latitude = ?,
              route_mileage = ?, predicted_arrive_time = ?, plan_freight = ?,
              endpoints_changed = IF(? = 1, 1, endpoints_changed), version = version + 1, update_name = ?
        WHERE id = ? AND version = ?`,
      [
        pickupArea, pickupAddress, pickupContact, pickupPhone, shipLocation,
        deliveryArea, deliveryAddress, receiverName, receiverPhone,
        start?.[0] ?? null, start?.[1] ?? null, end?.[0] ?? null, end?.[1] ?? null,
        routeMileage, predicted, estimatedFreight, pickupChanged || deliveryChanged ? 1 : 0, operator, task.id, task.version,
      ]
    );
    if (pickupChanged || deliveryChanged) {
      await conn.query(
        'UPDATE shipping_task_vehicle SET plan_freight = ?, update_name = ? WHERE task_id = ? AND deleted = 0',
        [estimatedFreight, operator, task.id],
      );
    }
    if (editPickup) {
      await conn.query(
        'UPDATE shipping_task_vehicle SET ship_location = ? WHERE task_id = ? AND deleted = 0',
        [shipLocation, task.id],
      );
    }
    const siblingIds = deliveryChanged
      ? await syncSiblingDestinations(conn, task, {
        deliveryArea, deliveryAddress, receiverName, receiverPhone, end,
      }, operator, req)
      : [];
    await writeStatusLog(conn, {
      taskId: task.id,
      taskNo: task.task_no,
      fromStatus: task.status,
      toStatus: task.status,
      source: 'STP',
      operator,
      remark: `编辑${sectionLabel}前：${JSON.stringify(before)}；后：${JSON.stringify(after)}；系统里程：${task.route_mileage ?? '—'} → ${routeMileage ?? '—'}km；系统运费：${task.plan_freight ?? '—'} → ${estimatedFreight ?? '—'}；预测到达：${task.predicted_arrive_time || '—'} → ${predicted || '—'}`,
    });
    const refreshIds = pickupChanged || deliveryChanged ? [task.id, ...siblingIds] : [];
    return { task, version: Number(task.version) + 1, after, start, end, routeMileage, predicted, estimatedFreight, refreshIds };
  });

  for (const taskId of result.refreshIds) scheduleRemainingRefresh(taskId);

  const responsePayload = {
    task_id: result.task.id,
    task_no: result.task.task_no,
    status: result.task.status,
    version: result.version,
    ...result.after,
    start_longitude: result.start?.[0] ?? null,
    start_latitude: result.start?.[1] ?? null,
    end_longitude: result.end?.[0] ?? null,
    end_latitude: result.end?.[1] ?? null,
    mileage: result.task.mileage,
    route_mileage: result.routeMileage,
    plan_freight: result.estimatedFreight,
    crm_plan_freight: result.task.crm_plan_freight,
    predicted_arrive_time: result.predicted,
  };
  void logRequestOperation(req, {
    bizType: 'TASK_ROUTE_EDIT',
    bizName: '编辑起终点',
    bizNo: result.task.task_no,
    operator,
    responseBody: responsePayload,
  });
  ok(res, responsePayload, `${sectionLabel}保存成功`);
}));

// ============ 手工单编辑（仅待派单；VIN 只读，换车走取消+重建） ============
router.put('/:id', wrap(async (req, res) => {
  const access = await requirePerm(req, 'tasks:manual-edit');
  const operator = access.accountName || operatorNameOf(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw errParam('任务 ID 不正确');
  const b = req.body || {};
  const p = b.pickup && typeof b.pickup === 'object' ? b.pickup : {};
  const d = b.delivery && typeof b.delivery === 'object' ? b.delivery : {};
  const v = b.vehicle && typeof b.vehicle === 'object' ? b.vehicle : {};

  const result = await withTransaction(async (conn) => {
    const task = await lockTask(conn, id);
    assertTaskInScope(req, task);
    assertVersion(task, b.version);
    if (task.task_source !== 'MANUAL') throw errBiz('CRM 下发的任务不支持整体编辑');
    if (task.status !== 'WAIT_DISPATCH') throw errState('仅「待派单」状态的手工任务可以编辑');
    const [vehicleRows] = await conn.query(
      'SELECT * FROM shipping_task_vehicle WHERE task_id = ? AND deleted = 0 ORDER BY id',
      [id],
    );
    const vehicle = vehicleRows[0];
    if (!vehicle) throw errBiz('任务缺少车辆明细，无法编辑');
    if (b.vin !== undefined && String(b.vin).trim().toUpperCase() !== String(vehicle.vin)) {
      throw errParam('编辑不允许修改 VIN，换车请取消任务后重新建单');
    }

    const customerName = routeText(b.customerName ?? b.customer_name, '客户名称', 128, true);
    const applyNo = b.applyNo === undefined ? (task.apply_no ?? null) : routeText(b.applyNo, '发运申请号', 64);
    const orderNo = v.orderNo === undefined && v.order_no === undefined
      ? (vehicle.order_no ?? null)
      : routeText(v.orderNo ?? v.order_no, '订单号', 64);
    if (orderNo) {
      const [dupOrder] = await conn.query(
        'SELECT task_no FROM shipping_task WHERE order_no = ? AND deleted = 0 AND id <> ? LIMIT 1',
        [orderNo, task.id],
      );
      if (dupOrder.length) throw errDup(`订单号 ${orderNo} 已存在任务 ${dupOrder[0].task_no}`);
    }
    const region = routeText(b.region, '大区', 64);
    const salesPerson = routeText(b.salesPerson ?? b.sales_person, '销售人员姓名', 64);
    const salesPhone = assertPhone(b.salesPhone ?? b.sales_phone, { label: '销售人员联系方式', required: false });
    const expected = parseExpected(b.customerExpectedPickupTime ?? b.customer_expected_pickup_time);
    const remark = routeText(b.remark, '备注', 500);
    const pickupArea = routeArea(p.area ?? p.pickupArea, '提车地区');
    const pickupAddress = routeText(p.address ?? p.pickupAddress, '提车详细地址', 255, true);
    const pickupContact = routeText(p.contact ?? p.pickupContact, '提车联系人', 64, true);
    const pickupPhone = assertPhone(p.phone ?? p.pickupPhone, { label: '提车联系电话', required: true });
    const factory = routeText(p.factory, '工厂', 128);
    const deliveryArea = routeArea(d.area ?? d.deliveryArea, '交付地区');
    const deliveryAddress = routeText(d.address ?? d.deliveryAddress, '交付详细地址', 255, true);
    const receiverName = routeText(d.contact ?? d.receiverName, '接车联系人', 64, true);
    const receiverPhone = assertPhone(d.phone ?? d.receiverPhone, { label: '接车人联系电话', required: true });
    const vehicleModel = routeText(v.vehicleModel ?? v.vehicle_model, '车型', 64);
    const engineConfig = routeText(v.engineConfig ?? v.engine_config, '发动机配置', 64);
    const cabinType = routeText(v.cabinType ?? v.cabin_type, '驾驶室类型', 32);
    const freightRaw = v.planFreight ?? v.plan_freight;
    const planFreight = freightRaw === undefined || freightRaw === null || freightRaw === ''
      ? null
      : assertAmount(freightRaw, { label: '计划运费', min: 0 });

    const pickupChanged = !areasEqual(pickupArea, task.pickup_area) || pickupAddress !== (task.pickup_address || '');
    const deliveryChanged = !areasEqual(deliveryArea, task.delivery_area) || deliveryAddress !== (task.delivery_address || '');
    const { start, end, routeMileage, predicted } = await recalcRoute(
      conn,
      task,
      { pickupArea, pickupAddress, deliveryArea, deliveryAddress },
      { pickupChanged, deliveryChanged },
    );
    const shipLocation = pickupAddress || task.ship_location;
    // 手工单未填计划运费时，按里程×默认阶梯单价计算预计运费。
    const estimatedFreight = planFreight ?? (await calcDefaultPlanFreight(routeMileage, conn))?.plan_freight ?? null;

    const before = {
      customerName: task.customer_name, applyNo: task.apply_no, orderNo: vehicle.order_no,
      region: task.region, salesPerson: task.sales_person,
      salesPhone: task.sales_phone, expectedPickup: task.customer_expected_pickup_time, remark: task.remark,
      factory: task.factory, pickupArea: task.pickup_area, pickupAddress: task.pickup_address,
      pickupContact: task.pickup_contact, pickupPhone: task.pickup_phone,
      deliveryArea: task.delivery_area, deliveryAddress: task.delivery_address,
      receiverName: task.receiver_name, receiverPhone: task.receiver_phone,
      vehicleModel: vehicle.vehicle_model, engineConfig: vehicle.engine_config,
      cabinType: vehicle.cabin_type, planFreight: vehicle.plan_freight,
    };
    const after = {
      customerName, applyNo, orderNo,
      region, salesPerson, salesPhone, expectedPickup: expected, remark,
      factory, pickupArea, pickupAddress, pickupContact, pickupPhone,
      deliveryArea, deliveryAddress, receiverName, receiverPhone,
      vehicleModel, engineConfig, cabinType, planFreight: estimatedFreight,
    };

    await conn.query(
      `UPDATE shipping_task
          SET customer_name = ?, apply_no = ?, order_no = ?, region = ?, sales_person = ?, sales_phone = ?,
              customer_expected_pickup_time = ?, remark = ?, factory = ?,
              pickup_area = ?, pickup_address = ?, pickup_contact = ?, pickup_phone = ?, ship_location = ?,
              delivery_area = ?, delivery_address = ?, receiver_name = ?, receiver_phone = ?,
              start_longitude = ?, start_latitude = ?, end_longitude = ?, end_latitude = ?,
              route_mileage = ?, predicted_arrive_time = ?, plan_freight = ?,
              endpoints_changed = IF(? = 1, 1, endpoints_changed), version = version + 1, update_name = ?
        WHERE id = ? AND version = ?`,
      [
        customerName, applyNo, orderNo, region, salesPerson, salesPhone,
        expected, remark, factory,
        pickupArea, pickupAddress, pickupContact, pickupPhone, shipLocation,
        deliveryArea, deliveryAddress, receiverName, receiverPhone,
        start?.[0] ?? null, start?.[1] ?? null, end?.[0] ?? null, end?.[1] ?? null,
        routeMileage, predicted, estimatedFreight, pickupChanged || deliveryChanged ? 1 : 0,
        operator, task.id, task.version,
      ],
    );
    await conn.query(
      `UPDATE shipping_task_vehicle
          SET order_no = ?, vehicle_model = ?, engine_config = ?, cabin_type = ?, plan_freight = ?, ship_location = ?, update_name = ?
        WHERE task_id = ? AND deleted = 0`,
      [orderNo, vehicleModel, engineConfig, cabinType, estimatedFreight, shipLocation, operator, task.id],
    );
    await writeStatusLog(conn, {
      taskId: task.id,
      taskNo: task.task_no,
      fromStatus: 'WAIT_DISPATCH',
      toStatus: 'WAIT_DISPATCH',
      source: 'STP',
      operator,
      remark: `编辑手工任务前：${JSON.stringify(before)}；后：${JSON.stringify(after)}；系统里程：${task.route_mileage ?? '—'} → ${routeMileage ?? '—'}km；预测到达：${task.predicted_arrive_time || '—'} → ${predicted || '—'}`,
    });
    return {
      taskNo: task.task_no,
      version: Number(task.version) + 1,
      routeMileage,
      predicted,
      refreshIds: pickupChanged || deliveryChanged ? [task.id] : [],
    };
  });

  for (const taskId of result.refreshIds) scheduleRemainingRefresh(taskId);

  const responsePayload = {
    task_id: id,
    task_no: result.taskNo,
    status: 'WAIT_DISPATCH',
    version: result.version,
    route_mileage: result.routeMileage,
    predicted_arrive_time: result.predicted,
  };
  void logRequestOperation(req, {
    bizType: 'MANUAL_TASK_EDIT',
    bizName: '编辑手工任务',
    bizNo: result.taskNo,
    operator,
    responseBody: responsePayload,
  });
  ok(res, responsePayload, '手工任务编辑成功');
}));

// ============ 手工建单：创建 / 取消 ============
router.post('/', wrap(async (req, res) => {
  const access = await requirePerm(req, 'tasks:create');
  const startedAt = Date.now();
  const operator = access.accountName || operatorNameOf(req);
  const result = await createManualTasks(req.body, operator);
  for (const t of result.tasks || []) {
    void logRequestOperation(req, {
      bizType: 'MANUAL_TASK_CREATE',
      bizName: '手工创建发运任务',
      bizNo: t.task_no,
      operator,
      responseBody: t,
      startedAt,
    });
  }
  ok(res, result, `已创建 ${result.tasks.length} 个发运任务`);
}));

function dispatchEta(task, at) {
  return systemEstimatedArriveTime(at, task.mileage, task.route_mileage, task.pickup_area);
}

/** 派单/改派计算承运商运费时的有效里程：优先路线预算里程，其次 CRM 计划里程 */
function effectiveTaskMileage(task) {
  const routeKm = Number(task?.route_mileage);
  return Number.isFinite(routeKm) && routeKm > 0 ? routeKm : task?.mileage;
}

function dispatchSuccessText(task, carrierName) {
  if (task.task_type === 'TRIAL') {
    return `派单成功，已同步狮桥发运系统（试用车不下发 WMS）（${carrierName}）`;
  }
  if (task.task_type === 'VALIDATION') {
    return `派单成功，已同步狮桥发运系统（验证车不下发 WMS）（${carrierName}）`;
  }
  if (task.task_source === 'MANUAL') {
    return `派单成功，已同步狮桥发运系统（手工单不下发 WMS）（${carrierName}）`;
  }
  return `派单成功，任务已同步狮桥发运系统并下发 WMS（${carrierName}）`;
}

// ============ 派单（契约 5.4：线路参考价只读，触发狮桥同步模拟） ============
router.post('/dispatch', wrap(async (req, res) => {
  const access = await requirePerm(req, 'tasks:dispatch');
  const operator = access.accountName || operatorNameOf(req);
  const { task_id, carrier_id, external_carrier_id, remark } = queryOf(req, TASK_WRITE_ALIASES);
  if (!task_id) throw errParam('任务 ID 必填');
  if (!carrier_id && !external_carrier_id) throw errParam('请选择承运商（carrier_id 或 external_carrier_id）');
  if (remark && String(remark).length > 500) throw errParam('派单备注不能超过 500 字');

  const result = await withTransaction(async (conn) => {
    const task = await lockTask(conn, task_id);
    assertVersion(task, req.body.version);          // 乐观锁校验（D0001）
    assertTaskInScope(req, task);
    if (task.status !== 'WAIT_DISPATCH') throw errState(`仅「待派单」状态的任务可以派单，当前状态不允许该操作`);
    const carrier = await resolveCarrierDispatchable(conn, { carrierId: carrier_id, externalCarrierId: external_carrier_id });
    const carrierId = Number(carrier.id);
    if (access.carriers !== 'ALL' && !access.carriers.includes(carrierId)) {
      throw errBiz('当前角色无权限派单给该承运商');
    }
    const calc = await calcCarrierPlanFreight(carrierId, effectiveTaskMileage(task), conn);
    const finalPlanFreight = calc?.plan_freight ?? task.plan_freight ?? task.crm_plan_freight;
    const dispatchedAt = shanghaiNowText();
    const systemEta = dispatchEta(task, dispatchedAt);
    const dispatchPayload = buildSQDispatchPayload({ ...task, plan_freight: finalPlanFreight, system_estimated_arrive_time: systemEta }, carrier);

    await conn.query(
      `UPDATE shipping_task SET carrier_id = ?, plan_freight = ?, status = 'DISPATCHED', predicted_arrive_time = ?, system_estimated_arrive_time = ?, version = version + 1, update_name = ? WHERE id = ? AND version = ?`,
      [carrierId, finalPlanFreight, systemEta, systemEta, operator, task.id, task.version]
    );
    if (calc?.plan_freight != null) {
      await conn.query(
        `UPDATE shipping_task_vehicle SET plan_freight = ?, update_name = ? WHERE task_id = ? AND deleted = 0`,
        [calc.plan_freight, operator, task.id]
      );
    }
    await writeDispatchRecord(conn, {
      taskId: task.id, taskNo: task.task_no, action: 'DISPATCH', carrierId,
      dispatchPerson: operator, remark: remark?.toString().trim() || null,
    });
    await writeStatusLog(conn, {
      taskId: task.id, taskNo: task.task_no, fromStatus: 'WAIT_DISPATCH', toStatus: 'DISPATCHED',
      source: 'STP', operator,
      remark: calc
        ? `派单至承运商：${carrier.carrier_name}（按里程 ${calc.mileage}km × ${calc.unit_price} 计算计划运费 ¥${calc.plan_freight}）`
        : `派单至承运商：${carrier.carrier_name}`,
    });
    return { task, carrier, carrierId, planFreight: finalPlanFreight, calc, dispatchPayload, systemEta, version: Number(task.version) + 1 };
  });

  const responsePayload = {
    task_id: Number(task_id),
    task_no: result.task.task_no,
    status: 'DISPATCHED',
    version: result.version,
    carrier_id: result.carrierId,
    carrier_name: result.carrier.carrier_name,
    external_carrier_id: result.carrier.external_carrier_id ?? null,
    plan_freight: result.planFreight,
    freight_calc: result.calc,
    system_estimated_arrive_time: result.systemEta,
    dispatch_payload: result.dispatchPayload,
  };
  void logRequestOperation(req, {
    bizType: 'TASK_DISPATCH',
    bizName: '派单',
    bizNo: result.task.task_no,
    operator,
    responseBody: responsePayload,
  });
  ok(res, responsePayload, dispatchSuccessText(result.task, result.carrier.carrier_name));
}));

// ============ 批量派单（契约 5.4：batch_no 同批相同，返回 dispatched/total_freight/skipped） ============
router.post('/batch-dispatch', wrap(async (req, res) => {
  const access = await requirePerm(req, 'tasks:dispatch');
  const operator = access.accountName || operatorNameOf(req);
  const { task_ids, carrier_id, external_carrier_id, remark } = queryOf(req, TASK_WRITE_ALIASES);
  if (!Array.isArray(task_ids) || !task_ids.length) throw errParam('请选择需要派单的任务');
  if (!carrier_id && !external_carrier_id) throw errParam('请选择承运商（carrier_id 或 external_carrier_id）');
  if (remark && String(remark).length > 500) throw errParam('批量派单备注不能超过 500 字');

  const skipped = [];
  let dispatched = 0;
  let manualCount = 0;
  let trialCount = 0;
  let totalFreight = 0;
  let resolvedCarrier = null;
  const dispatchPayloads = [];

  await withTransaction(async (conn) => {
    // 承运商校验（存在 + 合作中）与批次号生成与首单绑定
    const carrier = await resolveCarrierDispatchable(conn, { carrierId: carrier_id, externalCarrierId: external_carrier_id });
    const carrierId = Number(carrier.id);
    if (access.carriers !== 'ALL' && !access.carriers.includes(carrierId)) {
      throw errBiz('当前角色无权限派单给该承运商');
    }
    resolvedCarrier = carrier;
    let batchNo = null;

    for (const tid of task_ids) {
      const idNum = Number(tid);
      if (!Number.isInteger(idNum) || idNum <= 0) {
        skipped.push({ task_id: idNum, task_no: '', reason: '任务 ID 不正确' });
        continue;
      }
      let task;
      try {
        task = await lockTask(conn, idNum); // 行锁读取任务
      } catch (e) {
        if (e.code === 'D0002') { skipped.push({ task_id: idNum, task_no: '', reason: '任务不存在' }); continue; }
        throw e;
      }
      const skipReason = batchDispatchSkipReason(task);
      if (skipReason) {
        skipped.push({ task_id: idNum, task_no: task.task_no, reason: skipReason });
        continue;
      }
      try {
        assertTaskInScope(req, task);
      } catch (error) {
        skipped.push({ task_id: idNum, task_no: task.task_no, reason: error.message });
        continue;
      }
      if (!batchNo) batchNo = await nextSeq('PD', conn); // 批量派单批次号：PD+yyyyMMdd+4 位（同批相同）
      const calc = await calcCarrierPlanFreight(carrierId, effectiveTaskMileage(task), conn);
      const finalPlanFreight = calc?.plan_freight ?? task.plan_freight ?? task.crm_plan_freight;
      const systemEta = dispatchEta(task, shanghaiNowText());
      dispatchPayloads.push(buildSQDispatchPayload({ ...task, plan_freight: finalPlanFreight, system_estimated_arrive_time: systemEta }, carrier));

      await conn.query(
        `UPDATE shipping_task SET carrier_id = ?, plan_freight = ?, status = 'DISPATCHED', predicted_arrive_time = ?, system_estimated_arrive_time = ?, version = version + 1, update_name = ? WHERE id = ? AND version = ?`,
        [carrierId, finalPlanFreight, systemEta, systemEta, operator, task.id, task.version]
      );
      if (calc?.plan_freight != null) {
        await conn.query(
          `UPDATE shipping_task_vehicle SET plan_freight = ?, update_name = ? WHERE task_id = ? AND deleted = 0`,
          [calc.plan_freight, operator, task.id]
        );
      }
      await writeDispatchRecord(conn, {
        taskId: task.id, taskNo: task.task_no, action: 'DISPATCH', carrierId,
        batchNo, dispatchPerson: operator, remark: remark?.toString().trim() || null,
      });
      await writeStatusLog(conn, {
        taskId: task.id, taskNo: task.task_no, fromStatus: 'WAIT_DISPATCH', toStatus: 'DISPATCHED',
        source: 'STP', operator, remark: `批量派单（批次 ${batchNo}）至承运商：${carrier.carrier_name}`,
      });
      dispatched += 1;
      if (task.task_source === 'MANUAL') manualCount += 1;
      if (task.task_type === 'TRIAL') trialCount += 1;
      totalFreight += Number(finalPlanFreight) || 0;
    }
  });

  const responsePayload = {
    dispatched,
    total_freight: Number(totalFreight.toFixed(2)), // 成功单计划运费（参考价）合计
    carrier_id: resolvedCarrier ? Number(resolvedCarrier.id) : null,
    external_carrier_id: resolvedCarrier?.external_carrier_id ?? null,
    dispatch_payloads: dispatchPayloads,
    skipped,
  };
  void logRequestOperation(req, {
    bizType: 'TASK_BATCH_DISPATCH',
    bizName: '批量派单',
    bizNo: dispatchPayloads.map((p) => p.taskNo).filter(Boolean).join('、') || null,
    operator,
    responseBody: responsePayload,
  });
  ok(res, responsePayload, `批量派单完成：成功 ${dispatched} 单` + (skipped.length ? `，跳过 ${skipped.length} 单` : '') + (manualCount ? `，其中 ${manualCount} 单为手工单，已同步狮桥、不下发 WMS` : '') + (trialCount ? `，其中 ${trialCount} 单为试用车，已同步狮桥、不下发 WMS` : ''));
}));

// ============ 取消派单（仅已派单即司机未接单 -> 待派单，契约 3.1/5.4） ============
router.post('/dispatch/cancel', wrap(async (req, res) => {
  const access = await requirePerm(req, 'tasks:cancel');
  const operator = access.accountName || operatorNameOf(req);
  const { task_id, reason, remark } = queryOf(req, TASK_WRITE_ALIASES);
  if (!task_id) throw errParam('任务 ID 必填');
  if (!reason || !CANCEL_REASONS.includes(reason)) {
    throw errParam(`取消原因必填，且仅支持：${CANCEL_REASONS.join('/')}`);
  }
  if (remark && String(remark).length > 500) throw errParam('补充说明不能超过 500 字');

  const result = await withTransaction(async (conn) => {
    const task = await lockTask(conn, task_id);
    assertVersion(task, req.body.version);
    assertTaskInScope(req, task);
    if (task.status !== 'DISPATCHED') throw errState('仅「已派单」状态（司机未接单）的任务可以取消派单');

    await conn.query(
      `UPDATE shipping_task
         SET status = 'WAIT_DISPATCH', carrier_id = NULL, driver_id = NULL,
             version = version + 1, update_name = ?
       WHERE id = ? AND version = ?`,
      [operator, task.id, task.version]
    );
    await writeDispatchRecord(conn, {
      taskId: task.id, taskNo: task.task_no, action: 'CANCEL_DISPATCH', carrierId: task.carrier_id,
      dispatchPerson: operator, cancelReason: reason, remark: remark?.toString().trim() || null,
    });
    await writeStatusLog(conn, {
      taskId: task.id, taskNo: task.task_no, fromStatus: 'DISPATCHED', toStatus: 'WAIT_DISPATCH',
      source: 'STP', operator,
      remark: `取消派单：${reason}${remark ? `——${remark}` : ''}，已同步狮桥取消`,
    });
    return { task, version: Number(task.version) + 1 };
  });

  const responsePayload = {
    task_id: Number(task_id),
    task_no: result.task.task_no,
    status: 'WAIT_DISPATCH',
    version: result.version,
  };
  void logRequestOperation(req, {
    bizType: 'TASK_CANCEL_DISPATCH',
    bizName: '取消派单',
    bizNo: result.task.task_no,
    operator,
    responseBody: responsePayload,
  });
  ok(res, responsePayload, '已取消派单，任务回退到「待派单」，并同步狮桥取消');
}));

// ============ 改派（仅已派单，更换承运商，状态仍为已派单） ============
router.post('/dispatch/reassign', wrap(async (req, res) => {
  const access = await requirePerm(req, 'tasks:reassign');
  const operator = access.accountName || operatorNameOf(req);
  const { task_id, carrier_id, external_carrier_id, remark } = queryOf(req, TASK_WRITE_ALIASES);
  if (!task_id) throw errParam('任务 ID 必填');
  if (!carrier_id && !external_carrier_id) throw errParam('请选择新的承运商（carrier_id 或 external_carrier_id）');
  if (remark && String(remark).length > 500) throw errParam('派单备注不能超过 500 字');

  const result = await withTransaction(async (conn) => {
    const task = await lockTask(conn, task_id);
    assertVersion(task, req.body.version);
    assertTaskInScope(req, task);
    if (task.status !== 'DISPATCHED') throw errState('仅「已派单」状态的任务可以改派');
    const carrier = await resolveCarrierDispatchable(conn, { carrierId: carrier_id, externalCarrierId: external_carrier_id });
    const carrierId = Number(carrier.id);
    if (access.carriers !== 'ALL' && !access.carriers.includes(carrierId)) {
      throw errBiz('当前角色无权限派单给该承运商');
    }
    if (task.carrier_id === carrierId) throw errBiz('新承运商与原承运商相同，无需改派');
    const calc = await calcCarrierPlanFreight(carrierId, effectiveTaskMileage(task), conn);
    const finalPlanFreight = calc?.plan_freight ?? task.plan_freight ?? task.crm_plan_freight;
    const systemEta = dispatchEta(task, shanghaiNowText());
    const dispatchPayload = buildSQDispatchPayload({ ...task, plan_freight: finalPlanFreight, system_estimated_arrive_time: systemEta }, carrier);

    // 原承运商名称（用于留痕文案）
    const [oldCarrierRows] = await conn.query('SELECT carrier_name FROM carrier WHERE id = ?', [task.carrier_id]);
    const oldName = oldCarrierRows.length ? oldCarrierRows[0].carrier_name : '原承运商';

    await conn.query(
      `UPDATE shipping_task SET carrier_id = ?, plan_freight = ?, system_estimated_arrive_time = ?, version = version + 1, update_name = ? WHERE id = ? AND version = ?`,
      [carrierId, finalPlanFreight, systemEta, operator, task.id, task.version]
    );
    if (calc?.plan_freight != null) {
      await conn.query(
        `UPDATE shipping_task_vehicle SET plan_freight = ?, update_name = ? WHERE task_id = ? AND deleted = 0`,
        [calc.plan_freight, operator, task.id]
      );
    }
    await writeDispatchRecord(conn, {
      taskId: task.id, taskNo: task.task_no, action: 'REASSIGN', carrierId,
      dispatchPerson: operator, remark: remark?.toString().trim() || null,
    });
    await writeStatusLog(conn, {
      taskId: task.id, taskNo: task.task_no, fromStatus: 'DISPATCHED', toStatus: 'DISPATCHED',
      source: 'STP', operator,
      remark: `改派：${oldName} → ${carrier.carrier_name}，原派单已同步狮桥取消并重新下发`,
    });
    return { task, carrier, carrierId, planFreight: finalPlanFreight, calc, dispatchPayload, systemEta, version: Number(task.version) + 1 };
  });

  const responsePayload = {
    task_id: Number(task_id),
    task_no: result.task.task_no,
    status: 'DISPATCHED',
    version: result.version,
    carrier_id: result.carrierId,
    carrier_name: result.carrier.carrier_name,
    external_carrier_id: result.carrier.external_carrier_id ?? null,
    plan_freight: result.planFreight,
    freight_calc: result.calc,
    system_estimated_arrive_time: result.systemEta,
    dispatch_payload: result.dispatchPayload,
  };
  void logRequestOperation(req, {
    bizType: 'TASK_REASSIGN',
    bizName: '改派',
    bizNo: result.task.task_no,
    operator,
    responseBody: responsePayload,
  });
  ok(res, responsePayload, `改派成功：${result.carrier.carrier_name}，原派单已同步狮桥取消`);
}));

// 必须排在 /dispatch/cancel 之后，否则「dispatch」会被当成任务 id
router.post('/:id/cancel', wrap(async (req, res) => {
  const access = await requirePerm(req, 'tasks:manual-cancel');
  const operator = access.accountName || operatorNameOf(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw errParam('任务 ID 不正确');
  const result = await withTransaction(async (conn) => {
    const task = await lockTask(conn, id);
    assertTaskInScope(req, task);
    assertVersion(task, req.body?.version);
    if (task.task_source !== 'MANUAL') throw errBiz('CRM 下发的任务不能在 STP 里直接取消');
    if (task.status === 'CANCELLED') {
      return { task_id: task.id, task_no: task.task_no, status: 'CANCELLED', version: Number(task.version), idempotent: true };
    }
    if (task.status === 'DISPATCHED') throw errState('请先取消派单，回到待派单后再取消任务');
    if (task.status !== 'WAIT_DISPATCH') throw errState('仅待派单的手工任务可以取消');
    const reason = cutStr(String(req.body?.reason ?? req.body?.cancelReason ?? '手工取消').trim(), 255) || '手工取消';
    await conn.query(
      `UPDATE shipping_task
         SET status = 'CANCELLED', cancel_reason = ?, cancel_time = NOW(), version = version + 1, update_name = ?
       WHERE id = ? AND version = ?`,
      [reason, operator, task.id, task.version],
    );
    await writeStatusLog(conn, {
      taskId: task.id, taskNo: task.task_no, fromStatus: 'WAIT_DISPATCH', toStatus: 'CANCELLED',
      source: 'STP', operator, remark: `取消手工发运任务：${reason}`,
    });
    return { task_id: task.id, task_no: task.task_no, status: 'CANCELLED', version: Number(task.version) + 1, idempotent: false };
  });
  if (!result.idempotent) {
    void logRequestOperation(req, {
      bizType: 'MANUAL_TASK_CANCEL',
      bizName: '取消手工任务',
      bizNo: result.task_no,
      operator,
      responseBody: result,
    });
  }
  ok(res, result, result.idempotent ? '该任务已取消' : '手工任务已取消');
}));

/**
 * 路径 1：STP 调度发起在途异常结束（IN_TRANSIT → TERMINATING），通知狮桥回传实际产生运费。
 * 狮桥回传运费后由 /api/external/shipping-tasks/abnormal-end 推进到终态 ABNORMAL_END 并生成待对账运费单。
 */
router.post('/:id/abnormal-end', wrap(async (req, res) => {
  const access = await requirePerm(req, 'tasks:cancel');
  const operator = access.accountName || operatorNameOf(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw errParam('任务 ID 不正确');
  const reason = cutStr(String(req.body?.reason ?? '').trim(), 500);
  if (!reason) throw errParam('请填写异常结束原因');

  const result = await withTransaction(async (conn) => {
    const task = await lockTask(conn, id);
    assertTaskInScope(req, task);
    assertVersion(task, req.body?.version);
    if (task.status === 'TERMINATING') {
      return { task_id: task.id, task_no: task.task_no, status: 'TERMINATING', version: Number(task.version), idempotent: true };
    }
    if (task.status !== 'IN_TRANSIT') {
      throw errState(`当前任务状态为「${TASK_STATUS_LABELS[task.status] || task.status}」，仅在途任务可发起异常结束`);
    }

    await conn.query(
      `UPDATE shipping_task
          SET status = 'TERMINATING', abnormal_end_reason = ?, version = version + 1, update_name = ?
        WHERE id = ? AND version = ?`,
      [reason, operator, task.id, task.version],
    );
    await writeStatusLog(conn, {
      taskId: task.id,
      taskNo: task.task_no,
      fromStatus: 'IN_TRANSIT',
      toStatus: 'TERMINATING',
      source: 'STP',
      operator,
      remark: `发起在途异常结束，已通知承运商回传产生运费：${reason}`,
    });

    const outboundPayload = {
      event: 'ABNORMAL_END_REQUEST',
      taskNo: task.task_no,
      transportNo: task.transport_no || null,
      applyNo: task.apply_no || null,
      reason,
      operator,
    };
    await conn.query(
      `INSERT INTO outbound_retry_record
        (biz_type, biz_no, target_system, request_url, request_body, response_body,
         retry_count, max_retry_count, next_retry_time, status, carrier_id, create_name, update_name)
       VALUES ('TASK_ABNORMAL_END_PUSH_SQ', ?, 'SQ', NULL, ?, ?, 0, 5, NULL, 'SUCCESS', ?, ?, ?)`,
      [
        task.task_no,
        JSON.stringify(outboundPayload),
        JSON.stringify({ code: '00000', message: '已同步狮桥异常终止通知，等待回传运费' }),
        task.carrier_id || null,
        operator,
        operator,
      ],
    );

    return {
      task_id: task.id,
      task_no: task.task_no,
      status: 'TERMINATING',
      version: Number(task.version) + 1,
      idempotent: false,
    };
  });

  if (!result.idempotent) {
    void logRequestOperation(req, {
      bizType: 'TASK_ABNORMAL_END',
      bizName: '发起在途异常结束',
      bizNo: result.task_no,
      operator,
      responseBody: result,
    });
  }
  ok(res, result, result.idempotent ? '已发起异常结束，等待承运商回传运费' : '已通知承运商异常结束，等待回传产生运费');
}));

module.exports = router;
