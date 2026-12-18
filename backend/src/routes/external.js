/**
 * 外部系统接口（契约第 6 节，前缀 /api/external，camelCase，均幂等，不走登录态）
 *
 * 调用方与接口清单：
 *   CRM  ① POST /shipping-tasks/receive        发运申请任务接收（orderNo 幂等，一个订单一个任务一台车；同路径另挂 /crm/*）
 *   CRM  ② POST /esign/sync                     物流电子签同步（以 VIN 为主键挂电子签号；一签多 VIN vin/vinList；更换电子签时该 VIN 旧明细逻辑删除、台账只保留当前签；签署状态透传 CRM 原文，缺省「未签署」）
 *   CRM  ③ GET  /shipping-tasks/cancel-check    送车发运申请取消前状态查询
 *   狮桥 ④ POST /esign/receipt-sync             物流电子签签收回执确认（幂等，整签全部 VIN 明细回写）
 *   CRM  ⑥ POST /shipping-tasks/cancel          送车发运申请取消（按取消规则，不改动电子签签署状态）
 *   WMS  ⑧ POST /wms/outbound-status            WMS 出库状态同步（PICKED→OUTBOUND→IN_TRANSIT，司机提车在前、仓库出库在后）
 *   狮桥 ⑩ POST /drivers/sync                   司机信息同步（支持单条/批量，承运商内按身份证号/第三方ID UPSERT，source=2）
 *   狮桥 ⑪ POST /tracking/report                在途点位上报（写 transport_track，仅记录轨迹不改状态）
 *   狮桥 ⑫ POST /shipping-tasks/accept          承运商接单（DISPATCHED→CARRIER_ACCEPTED，分配司机，可回填承运单号/计划提车/预计到达；同路径另挂 /sq/*）
 *   狮桥 ⑫ POST /shipping-tasks/cancel-accept   承运商取消接单（CARRIER_ACCEPTED→DISPATCHED）
 *   狮桥 ⑫ POST /shipping-tasks/pickup          司机提车（CARRIER_ACCEPTED→PICKED，含提车照片）
 *   狮桥 ⑫ POST /shipping-tasks/arrive          司机到达（IN_TRANSIT→ARRIVED，回填实际运费/里程）
 *   狮桥 ⑫ POST /shipping-tasks/finish          司机完结（ARRIVED→FINISHED）
 *   狮桥 ⑬ POST /shipping-tasks/exception       运输异常上报（requestNo 幂等，STP 生成 YC 异常编号）
 *   CRM  ⑭ POST /esign/sign-status              电子签签署状态同步（全量透传 CRM 原文状态；一签多 VIN 推进活跃明细行，仅「已完成签署」回填 sign_time）
 *
 * 统一定位（契约第 6 节）：优先 applyNo（发运申请号，CRM 业务主键），兼容 taskNo；都无 → A0001。
 * 系统触发写入时 create_name/update_name 记来源系统：CRM 系统 / 狮桥物流 / WMS 系统。
 */
const { Router } = require('express');
const { query, withTransaction, nextSeq } = require('../db');
const {
  wrap, ok, errParam, errBiz, errDup, errState, errNotFound,
  localDateStr, assertPhone, assertIdCard, assertAmount, cutStr,
  EXCEPTION_TYPES, PRE_ARRIVAL_TASK_STATUSES,
} = require('../helpers');
const { ensureDriverAccount } = require('../services/driverAccount');
const { calcDefaultPlanFreight, calcActualFreight } = require('../freightCalc');
const { predictedArriveTime, delayMinutes, scheduleRemainingRefresh } = require('../services/taskEstimate');
const { applyManualPickup } = require('../services/manualTaskPickup');
const { applyTrialPickup } = require('../services/trialTaskPickup');
const { pushEsignCreate } = require('../services/esignCreate');
const {
  VDM_ACCEPT_PUSH, VDM_ARRIVE_PUSH, VDM_PHOTOS_PUSH, VDM_STATUS_PUSH, VDM_ABNORMAL_END_PUSH,
  isVdmTask, insertVdmOutbound, dispatchVdmOutbound,
} = require('../services/vdmOutbound');
const { buildSQDispatchPayload } = require('../services/sqDispatch');
const { buildArrivalActuals } = require('../services/taskActuals');
const { planTrackRoute } = require('../services/trackRoute');
const { geocodeAddress, drivingDistanceKm, fullAddress } = require('../services/amapRoute');
const { isDateOnly, parseDateTime, assertNotBefore } = require('../services/externalTime');
const {
  resolveVehicleOrigin, classifyRePush, chooseRouteMileage,
} = require('../services/taskOrigin');

const router = Router();

/* ======================= 通用辅助 ======================= */

/** 地区统一为「省|市|区」格式，兼容 / ／ > ＞ 、 等分隔符 */
function normalizeRegion(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const parts = text.split(/[|｜/／>＞、]+/).map((part) => part.trim()).filter(Boolean);
  return cutStr(parts.join('|'), 128) || null;
}

/**
 * 外部回调统一定位任务（非事务版）：优先 orderNo（一车一单唯一标识），其次 taskNo，兼容 applyNo（须唯一对应单任务）。
 */
async function resolveTask({ orderNo, applyNo, taskNo }) {
  const order = String(orderNo ?? '').trim();
  const apply = String(applyNo ?? '').trim();
  const no = String(taskNo ?? '').trim();
  if (!order && !no && !apply) throw errParam('请提供订单号 orderNo（推荐）、任务单号 taskNo 或发运申请号 applyNo');
  let rows;
  if (order) {
    rows = await query('SELECT * FROM shipping_task WHERE order_no = ? AND deleted = 0', [order]);
    if (!rows.length) throw errNotFound(`订单号 ${order} 对应的任务不存在`);
    return rows[0];
  }
  if (no) {
    rows = await query('SELECT * FROM shipping_task WHERE task_no = ? AND deleted = 0', [no]);
    if (!rows.length) throw errNotFound(`任务单号 ${no} 对应的任务不存在`);
    return rows[0];
  }
  rows = await query('SELECT * FROM shipping_task WHERE apply_no = ? AND deleted = 0 ORDER BY id', [apply]);
  if (!rows.length) throw errNotFound(`发运申请号 ${apply} 对应的任务不存在`);
  if (rows.length > 1) throw errParam(`发运申请号 ${apply} 对应 ${rows.length} 条任务，请改用订单号 orderNo 定位具体车辆`);
  return rows[0];
}

/** 写任务状态流转日志（from_status 初始为 NULL；source: STP/CRM/SQ/WMS） */
async function writeStatusLog(conn, { taskId, taskNo, fromStatus, toStatus, source, operator, remark, photos }) {
  await conn.query(
    `INSERT INTO task_status_log (task_id, task_no, from_status, to_status, source, operator, remark, photos, create_name, update_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [taskId, taskNo, fromStatus ?? null, toStatus, source, operator, cutStr(remark, 255),
      photos && photos.length ? JSON.stringify(photos) : null, operator, operator]
  );
}

/** 提车照片入参规范化：去空、去重、仅接受 http(s) URL */
function normalizePhotos(photos) {
  if (!Array.isArray(photos)) return null;
  const list = [...new Set(photos.map((p) => String(p ?? '').trim()).filter((p) => /^https?:\/\//i.test(p)))];
  return list.length ? list : null;
}


function parseDateOnly(value, label) {
  const parsed = parseDateTime(value, label);
  return parsed ? parsed.slice(0, 10) : null;
}

function optionalCoordinate(value, label, min, max) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw errParam(`${label}格式不正确，取值范围 ${min} ~ ${max}`);
  return n;
}

async function locateOrigin(origin) {
  if (origin.startLongitude != null && origin.startLatitude != null) {
    return [origin.startLongitude, origin.startLatitude];
  }
  const address = fullAddress(origin.pickupArea, origin.pickupAddress);
  if (!address) return null;
  return geocodeAddress(address);
}

/** 待派单起点被 CRM 改了：不覆盖，写入异常列表和任务日志，响应里反馈异常。 */
async function recordOriginMismatch(conn, { existing, origin, operator }) {
  const reportNo = `ORIGIN-${existing.task_no}`;
  const [found] = await conn.query(
    'SELECT id FROM transport_exception WHERE report_no = ? FOR UPDATE',
    [reportNo],
  );
  const reason = cutStr(
    `CRM重复下发起点不一致，未覆盖。原地址：${existing.pickup_address || '—'}；本次地址：${origin.pickupAddress || '—'}`,
    500,
  );
  if (!found.length) {
    await conn.query(
      `INSERT INTO transport_exception
        (report_no, task_id, exception_type, delay_days, reason, reporter, report_time)
       VALUES (?, ?, '发运前异常', 0, ?, 'CRM 系统', ?)`,
      [reportNo, existing.id, reason, nowStr()],
    );
    await writeStatusLog(conn, {
      taskId: existing.id,
      taskNo: existing.task_no,
      fromStatus: existing.status,
      toStatus: existing.status,
      source: 'CRM',
      operator,
      remark: reason,
    });
  }
  return {
    orderNo: existing.order_no,
    taskNo: existing.task_no,
    vin: existing.vin,
    message: '反馈异常：待派单任务起点与已接收记录不一致，未覆盖',
  };
}

/** 本地当前时间 YYYY-MM-DD HH:mm:ss（与 parseDateTime 输出同格式，可直接字符串比较） */
function nowStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 节点时间不得晚于当前时间（禁止未来时间回传） */
function assertNotFuture(timeStr, label) {
  if (timeStr && timeStr > nowStr()) throw errParam(`${label} 不能晚于当前时间（${nowStr()}）`);
}


/**
 * CRM 取消规则（契约 3.1）：
 *   WAIT_DISPATCH 可取消；DISPATCHED 需先在 STP 取消派单；CARRIER_ACCEPTED 需承运商取消接单；
 *   OUTBOUND 及之后车辆已出库发运不可取消；CANCELLED 已取消（幂等）。
 * @returns {{cancellable:boolean, message:string, done:boolean}} done=已处于终态可直接返回
 */
function cancelRule(status) {
  switch (status) {
    case 'WAIT_DISPATCH':
      return { cancellable: true, message: '当前为待派单状态，可以取消', done: false };
    case 'DISPATCHED':
      return { cancellable: false, message: '当前为已派单状态，请先在 STP 取消派单后再同步取消', done: false };
    case 'CARRIER_ACCEPTED':
      return { cancellable: false, message: '承运商已接单，需联系承运商取消接单后再同步取消', done: false };
    case 'CANCELLED':
      return { cancellable: false, message: '该任务已取消，无需重复操作', done: true };
    case 'IN_TRANSIT':
    case 'TERMINATING':
      return { cancellable: false, message: '任务已在途产生运费，不可取消，请走异常结束流程', done: false };
    case 'ABNORMAL_END':
      return { cancellable: false, message: '该任务已异常结束，不可取消', done: false };
    default: // OUTBOUND / PICKED / ARRIVED / FINISHED
      return { cancellable: false, message: '车辆已出库发运，不可取消', done: false };
  }
}

/* ======================= ① CRM：发运申请任务接收 ======================= */
function parseTransportMode(rawVal) {
  if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') return null;
  const raw = String(rawVal).trim();
  if (raw === '1' || raw === '人工驾送') return { code: 1, label: '人工驾送' };
  if (raw === '2' || raw === '物流托运') return { code: 2, label: '物流托运' };
  throw errParam('运送方式 transportMode 仅支持 1(人工驾送) 或 2(物流托运)');
}

function incomingTaskType(req) {
  const body = req.body || {};
  const rawVal = body.taskType ?? body.task_type;
  const raw = rawVal === undefined || rawVal === null ? '' : String(rawVal).trim().toUpperCase();
  const pathText = String(req.path || '');
  const trialPath = pathText.includes('trial-tasks');
  const validationPath = pathText.includes('validation-tasks') || pathText.includes('/vdm/');
  if (!raw) return validationPath ? 'VALIDATION' : (trialPath ? 'TRIAL' : 'DELIVERY');
  if (raw === '1' || raw === 'DELIVERY') return 'DELIVERY';
  if (raw === '2' || raw === 'TRIAL') return 'TRIAL';
  if (raw === '3' || raw === 'VALIDATION') return 'VALIDATION';
  throw errParam('业务类型 taskType 仅支持 1(整车销售)、2(试用车)、3(验证车) 或 DELIVERY/TRIAL/VALIDATION');
}

// POST /api/external/shipping-tasks/receive
// 同时挂载 /crm/shipping-tasks/receive、/trial-tasks/receive、/vdm/validation-tasks/receive 等
// 一个申请可含多个订单，每个订单一台车、一条任务。orderNo 非空时全局幂等：同申请同 VIN 重复下发返回原任务。
router.post([
  '/shipping-tasks/receive',
  '/crm/shipping-tasks/receive',
  '/trial-tasks/receive',
  '/crm/trial-tasks/receive',
  '/validation-tasks/receive',
  '/vdm/validation-tasks/receive',
], wrap(async (req, res) => {
  const b = req.body || {};
  const taskType = incomingTaskType(req);
  const isTrial = taskType === 'TRIAL';
  const isValidation = taskType === 'VALIDATION';
  const isDirectDispatch = isTrial || isValidation;
  const taskSource = (isValidation || String(req.path || '').includes('/vdm/')) ? 'VDM' : 'CRM';
  const rawCarrierCode = String(b.defaultCarrierCode ?? b.default_carrier_code ?? b.carrierCode ?? b.carrier_code ?? '').trim();
  const defaultCarrierCode = rawCarrierCode || (isDirectDispatch ? 'CAR-001' : '');
  const applyNo = String(b.applyNo ?? b.apply_no ?? '').trim();
  if (!applyNo) throw errParam('发运申请号 applyNo 必填');
  const applyTime = parseDateTime(b.applyTime ?? b.apply_time, '申请时间 applyTime');
  const applicantName = cutStr(String(b.applicantName ?? b.applicant ?? b.applicant_name ?? '').trim(), 64) || null;
  const applicantId = cutStr(String(b.applicantId ?? b.applicantCode ?? b.applicant_id ?? '').trim(), 64) || null;
  const parsedTransportMode = isValidation
    ? parseTransportMode(b.transportMode ?? b.transport_mode ?? b.shipMethod ?? b.ship_method)
    : null;
  const customerName = String(b.customerName ?? b.departmentName ?? (isValidation ? (applicantName || '验证车任务') : '')).trim();
  if (!customerName) throw errParam('客户名称 customerName 必填');
  const companyEntity = cutStr(String(b.companyEntity ?? b.companyName ?? b.company_entity ?? b.consignor ?? '').trim(), 128) || null;
  const deliveryArea = normalizeRegion(b.deliveryArea ?? b.receiverArea ?? b.delivery_area);
  if (isDirectDispatch && !deliveryArea) throw errParam('接车省市区 deliveryArea 必填');
  const deliveryAddress = String(b.deliveryAddress ?? b.receiverAddress ?? b.delivery_address ?? '').trim();
  if (!deliveryAddress) throw errParam('交付地址 deliveryAddress 必填');

  // VDM 兼容顶层平铺单车字段（vin / internalVin）或标准 vehicles 数组
  const rawVehiclesInput = Array.isArray(b.vehicles) && b.vehicles.length
    ? b.vehicles
    : (isValidation && (b.vin || b.internalVin || b.internal_vin)
      ? [{
          vin: b.vin ?? b.internalVin ?? b.internal_vin,
          internalNo: b.internalNo ?? b.internal_no,
          vehicleForm: b.vehicleForm ?? b.vehicle_form,
          currentWarehouse: b.currentWarehouse ?? b.current_warehouse,
          vehicleOwner: b.vehicleOwner ?? b.vehicle_owner,
          vehicleStatus: b.vehicleStatus ?? b.vehicle_status,
          shipLocation: b.currentWarehouse ?? b.shipLocation,
        }]
      : []);
  if (!rawVehiclesInput.length) throw errParam('车辆明细 vehicles 必填（至少一个订单）');
  if (rawVehiclesInput.length > 200) throw errParam('单次发运申请车辆数不能超过 200 台');
  if (b.remark && String(b.remark).length > 500) throw errParam('备注 remark 不能超过 500 字');
  const defaultSystemOperator = taskSource === 'VDM' ? 'VDM 系统' : 'CRM 系统';
  const operator = cutStr(String(b.operator ?? '').trim(), 64) || defaultSystemOperator;

  const orderNos = new Set();
  const vins = new Set();
  const vehicles = rawVehiclesInput.map((vehicle, index) => {
    const rawOrderNo = String(vehicle?.orderNo ?? '').trim();
    const vin = String(vehicle?.vin ?? vehicle?.internalVin ?? '').trim().toUpperCase();
    if (!isDirectDispatch && !rawOrderNo) throw errParam(`第 ${index + 1} 台车的订单号 orderNo 必填（一车一单）`);
    if (rawOrderNo && orderNos.has(rawOrderNo)) throw errParam(`订单号 ${rawOrderNo} 在本次申请中重复`);
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) throw errParam(`第 ${index + 1} 台车的 VIN 格式不正确，应为 17 位`);
    if (vins.has(vin)) throw errParam(`VIN ${vin} 在本次申请中重复`);
    if (rawOrderNo) orderNos.add(rawOrderNo);
    vins.add(vin);
    return { ...vehicle, orderNo: rawOrderNo ? cutStr(rawOrderNo, 64) : null, vin };
  });

  const salesPhone = assertPhone(b.salesPhone, { label: '销售人员电话 salesPhone', required: false });
  const receiverPhone = assertPhone(b.receiverPhone ?? b.receiverContactPhone ?? b.receiver_phone, { label: '接车人电话 receiverPhone', required: isDirectDispatch });
  const receiverName = cutStr(String(
    b.receiverName ?? b.receiver ?? b.internalReceiverName ?? b.externalReceiverName ?? b.receiver_name ?? ''
  ).trim(), 64) || null;
  if (isDirectDispatch && !receiverName) throw errParam('接车联系人 receiverName 必填');
  const factory = String(b.factory ?? '').trim();
  if (!isDirectDispatch && !factory) throw errParam('生产工厂 factory 必填');
  const storageLocation = String(b.storageLocation ?? b.currentWarehouse ?? '').trim();
  if (!isDirectDispatch && !storageLocation) throw errParam('存放地点 storageLocation 必填');
  const pickupArea = normalizeRegion(b.pickupArea ?? b.senderArea ?? b.pickup_area);
  const pickupAddress = cutStr(String(b.pickupAddress ?? b.senderAddress ?? b.pickup_address ?? '').trim(), 255) || null;
  const pickupContact = cutStr(String(
    b.pickupContact ?? b.internalSenderName ?? b.externalSenderName ?? b.senderName ?? b.pickup_contact ?? ''
  ).trim(), 64) || null;
  const pickupPhone = assertPhone(b.pickupPhone ?? b.senderPhone ?? b.pickup_phone, { label: '提车联系电话 pickupPhone', required: false });
  const headShipLocation = String(b.shipLocation ?? b.currentWarehouse ?? '').trim();
  if (!isDirectDispatch) {
    vehicles.forEach((vehicle, index) => {
      if (!String(vehicle.shipLocation ?? '').trim() && !headShipLocation) {
        throw errParam(`第 ${index + 1} 台车的发运地点 shipLocation 必填（或顶层 shipLocation 统一提供）`);
      }
    });
  }
  // CRM 下发客户预计提车时间；VDM 下发预计运送日期 expectedShipDate
  const customerExpectedPickupTime = parseDateTime(
    b.customerExpectedPickupTime ?? b.expectedShipDate ?? b.expected_ship_date ?? b.planPickupDate,
    '客户预计提车时间 customerExpectedPickupTime'
  );

  const startLongitude = optionalCoordinate(b.startLongitude, '起点经度 startLongitude', -180, 180);
  const startLatitude = optionalCoordinate(b.startLatitude, '起点纬度 startLatitude', -90, 90);
  const endLongitude = optionalCoordinate(b.endLongitude, '终点经度 endLongitude', -180, 180);
  const endLatitude = optionalCoordinate(b.endLatitude, '终点纬度 startLatitude'.replace('start', 'end'), -90, 90);
  if (isTrial && (endLongitude == null || endLatitude == null)) {
    throw errParam('终点经纬度 endLongitude / endLatitude 必填');
  }
  const headerOrigin = {
    pickupArea, pickupAddress, pickupContact, pickupPhone,
    factory, storageLocation, shipLocation: headShipLocation,
    startLongitude, startLatitude,
  };
  const resolvedVehicles = vehicles.map((vehicle, index) => {
    const origin = resolveVehicleOrigin(vehicle, headerOrigin);
    const vehiclePickupArea = normalizeRegion(origin.pickupArea);
    const vehiclePickupAddress = cutStr(origin.pickupAddress || '', 255) || null;
    const vehiclePickupContact = cutStr(origin.pickupContact || '', 64) || null;
    const vehiclePickupPhone = assertPhone(origin.pickupPhone, { label: '提车联系电话 pickupPhone', required: isDirectDispatch });
    const vehicleStartLon = optionalCoordinate(origin.startLongitude, '起点经度 startLongitude', -180, 180);
    const vehicleStartLat = optionalCoordinate(origin.startLatitude, '起点纬度 startLatitude', -90, 90);
    if (isDirectDispatch) {
      if (!vehiclePickupArea) throw errParam(`第 ${index + 1} 台车的起点省市区 pickupArea 必填`);
      if (!vehiclePickupAddress) throw errParam(`第 ${index + 1} 台车的起点详细地址 pickupAddress 必填`);
      if (!vehiclePickupContact) throw errParam(`第 ${index + 1} 台车的起点联系人 pickupContact 必填`);
      if (isTrial && (vehicleStartLon == null || vehicleStartLat == null)) {
        throw errParam(`第 ${index + 1} 台车的起点经纬度 startLongitude / startLatitude 必填`);
      }
    }
    return {
      vehicle,
      origin: {
        ...origin,
        pickupArea: vehiclePickupArea,
        pickupAddress: vehiclePickupAddress,
        pickupContact: vehiclePickupContact,
        pickupPhone: vehiclePickupPhone,
        startLongitude: vehicleStartLon,
        startLatitude: vehicleStartLat,
      },
    };
  });
  const vehicleFreights = vehicles.map((vehicle) => (vehicle.planFreight === undefined || vehicle.planFreight === null || vehicle.planFreight === ''
    ? null : assertAmount(vehicle.planFreight, { label: '车辆计划运费 planFreight' })));
  const topLevelFreight = b.planFreight === undefined || b.planFreight === null || b.planFreight === ''
    ? null : assertAmount(b.planFreight, { label: '计划运费 planFreight' });
  const mileage = assertAmount(b.mileage, { label: '里程 mileage', required: false });
  const vehicleMileages = vehicles.map((vehicle) => (vehicle.mileage === undefined || vehicle.mileage === null || vehicle.mileage === ''
    ? mileage : assertAmount(vehicle.mileage, { label: '车辆预计里程 mileage', min: 0 })));

  let result;
  try {
    result = await withTransaction(async (conn) => {
      const nonEmptyOrderNos = vehicles.map((vehicle) => vehicle.orderNo).filter(Boolean);
      let existingRows = [];
      if (nonEmptyOrderNos.length) {
        const orderPlaceholders = nonEmptyOrderNos.map(() => '?').join(', ');
        [existingRows] = await conn.query(
          `SELECT t.id, t.task_no, t.apply_no, t.order_no, t.status,
                  t.pickup_area, t.pickup_address, t.start_longitude, t.start_latitude,
                  (SELECT v.vin FROM shipping_task_vehicle v WHERE v.task_id = t.id AND v.deleted = 0 ORDER BY v.id LIMIT 1) AS vin
             FROM shipping_task t
            WHERE t.order_no IN (${orderPlaceholders}) AND t.deleted = 0
            FOR UPDATE`,
          nonEmptyOrderNos
        );
      }
      const existingByOrder = new Map(existingRows.map((row) => [row.order_no, row]));
      const vinPlaceholders = vehicles.map(() => '?').join(', ');
      const orderByVin = new Map(vehicles.map((vehicle) => [vehicle.vin, vehicle.orderNo]));
      const [vinRows] = await conn.query(
        `SELECT t.id, t.task_no, t.apply_no, t.order_no, t.status,
                t.pickup_area, t.pickup_address, t.start_longitude, t.start_latitude, v.vin
           FROM shipping_task t
           JOIN shipping_task_vehicle v ON v.task_id = t.id AND v.deleted = 0
          WHERE t.apply_no = ? AND t.deleted = 0 AND v.vin IN (${vinPlaceholders})
          FOR UPDATE`,
        [applyNo, ...vehicles.map((vehicle) => vehicle.vin)]
      );
      const existingByVin = new Map();
      for (const row of vinRows) {
        const vinKey = String(row.vin).toUpperCase();
        const incomingOrderNo = orderByVin.get(vinKey) ?? null;
        if ((row.order_no ?? null) !== incomingOrderNo) {
          throw errDup(`VIN ${row.vin} 已绑定发运申请 ${applyNo} 的订单 ${row.order_no ?? '（无订单号）'}，不可重复分配`);
        }
        if (!row.order_no) {
          existingByVin.set(vinKey, row);
        }
      }
      let defaultCarrier = null;
      if (defaultCarrierCode) {
        const [crows] = await conn.query(
          'SELECT * FROM carrier WHERE carrier_code = ? AND deleted = 0 AND status = 1 LIMIT 1',
          [defaultCarrierCode],
        );
        if (crows.length) {
          defaultCarrier = crows[0];
        } else if (rawCarrierCode) {
          throw errNotFound(`默认承运商编码 ${rawCarrierCode} 不存在或已停用`);
        }
      }
      const tasks = [];
      const exceptions = [];
      let endPoint = endLongitude != null && endLatitude != null ? [endLongitude, endLatitude] : null;
      if (!endPoint) endPoint = await geocodeAddress(fullAddress(deliveryArea, deliveryAddress));

      for (let index = 0; index < resolvedVehicles.length; index += 1) {
        const { vehicle, origin } = resolvedVehicles[index];
        const vehiclePickupArea = origin.pickupArea;
        const vehiclePickupAddress = origin.pickupAddress;
        const vehiclePickupContact = origin.pickupContact;
        const vehiclePickupPhone = origin.pickupPhone;
        const vehicleFactory = cutStr(origin.factory || '', 128) || null;
        const vehicleStorage = cutStr(origin.storageLocation || '', 128) || null;
        const shipLocation = cutStr(origin.shipLocation || '', 128) || (isDirectDispatch ? (vehicleStorage || vehiclePickupAddress || null) : null);
        const incomingOrigin = {
          pickupArea: vehiclePickupArea,
          pickupAddress: vehiclePickupAddress,
          startLongitude: origin.startLongitude,
          startLatitude: origin.startLatitude,
        };
        const existing = vehicle.orderNo ? existingByOrder.get(vehicle.orderNo) : existingByVin.get(vehicle.vin);
        if (existing) {
          if (existing.apply_no !== applyNo) throw errDup(`订单号 ${vehicle.orderNo} 已属于发运申请 ${existing.apply_no}`);
          if (String(existing.vin ?? '').toUpperCase() !== vehicle.vin) throw errDup(`订单号 ${vehicle.orderNo} 已绑定其他 VIN`);
          if (classifyRePush(existing, incomingOrigin) === 'exception') {
            const feedback = await recordOriginMismatch(conn, { existing, origin: incomingOrigin, operator });
            exceptions.push(feedback);
            tasks.push({
              orderNo: vehicle.orderNo, taskNo: existing.task_no, vin: vehicle.vin,
              status: existing.status, created: false, exception: true,
            });
            continue;
          }
          tasks.push({ orderNo: vehicle.orderNo, taskNo: existing.task_no, vin: vehicle.vin, status: existing.status, created: false });
          continue;
        }

        const taskNo = await nextSeq('FY', conn);
        const planFreight = vehicleFreights[index] ?? (vehicles.length === 1 ? topLevelFreight : null);
        const plannedMileage = vehicleMileages[index];
        const startPoint = await locateOrigin(incomingOrigin);
        let drivenKm = null;
        if (startPoint && endPoint) {
          drivenKm = await drivingDistanceKm(startPoint.join(','), endPoint.join(','));
        }
        // 系统里程：上游有值优先采用上游，无上游时取 STP 高德导航里程；系统运费同理
        const routeMileage = chooseRouteMileage(drivenKm, plannedMileage, { preferUpstream: true });
        const estimatedFreight = planFreight ?? (await calcDefaultPlanFreight(routeMileage, conn))?.plan_freight ?? null;
        const initStatus = defaultCarrier ? 'DISPATCHED' : 'WAIT_DISPATCH';
        const initCarrierId = defaultCarrier ? Number(defaultCarrier.id) : null;
        const shipMethodText = parsedTransportMode?.label || cutStr(String(b.shipMethod ?? '送车').trim(), 16) || '送车';
        const [inserted] = await conn.query(
          `INSERT INTO shipping_task
            (task_no, task_source, task_type, apply_no, apply_time, applicant_name, applicant_id,
             order_no, customer_name, company_entity, region, sales_person, sales_phone, delivery_area, delivery_address,
             receiver_name, receiver_phone, factory, storage_location, ship_method, transport_mode,
             pickup_area, pickup_address, pickup_contact, pickup_phone,
             ship_location, start_longitude, start_latitude, end_longitude, end_latitude, customer_expected_pickup_time,
             plan_freight, crm_plan_freight, mileage, route_mileage, need_esign, carrier_id, status, remark, create_name, update_name)
           VALUES (?, ?, ?, ?, ?, ?, ?,
                   ?, ?, ?, ?, ?, ?, ?, ?,
                   ?, ?, ?, ?, ?, ?,
                   ?, ?, ?, ?,
                   ?, ?, ?, ?, ?, ?,
                   ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [taskNo, taskSource, taskType, applyNo, applyTime, applicantName, applicantId,
            vehicle.orderNo, cutStr(customerName, 128), companyEntity,
            cutStr(String(b.region ?? '').trim(), 64) || null,
            cutStr(String(b.salesPerson ?? '').trim(), 64) || null,
            salesPhone,
            deliveryArea,
            cutStr(deliveryAddress, 255), receiverName, receiverPhone,
            vehicleFactory, vehicleStorage, shipMethodText, parsedTransportMode?.code ?? null,
            vehiclePickupArea, vehiclePickupAddress, vehiclePickupContact, vehiclePickupPhone, shipLocation,
            startPoint?.[0] ?? null, startPoint?.[1] ?? null, endPoint?.[0] ?? null, endPoint?.[1] ?? null, customerExpectedPickupTime,
            estimatedFreight, planFreight, plannedMileage, routeMileage, isDirectDispatch ? 0 : 1, initCarrierId, initStatus,
            cutStr(String(b.remark ?? '').trim(), 500) || null, defaultSystemOperator, defaultSystemOperator]
        );
        const taskId = inserted.insertId;
        const plateNoVal = vehicle.plateNo || vehicle.plate_no ? cutStr(String(vehicle.plateNo ?? vehicle.plate_no).trim(), 24) : null;
        const internalNoVal = (vehicle.internalNo ?? vehicle.internal_no) ? cutStr(String(vehicle.internalNo ?? vehicle.internal_no).trim(), 64) : null;
        const vehicleFormVal = (vehicle.vehicleForm ?? vehicle.vehicle_form) ? cutStr(String(vehicle.vehicleForm ?? vehicle.vehicle_form).trim(), 64) : null;
        const currentWarehouseVal = (vehicle.currentWarehouse ?? vehicle.current_warehouse) ? cutStr(String(vehicle.currentWarehouse ?? vehicle.current_warehouse).trim(), 128) : null;
        const vehicleOwnerVal = (vehicle.vehicleOwner ?? vehicle.vehicle_owner) ? cutStr(String(vehicle.vehicleOwner ?? vehicle.vehicle_owner).trim(), 64) : null;
        const vehicleStatusVal = (vehicle.vehicleStatus ?? vehicle.vehicle_status) ? cutStr(String(vehicle.vehicleStatus ?? vehicle.vehicle_status).trim(), 64) : null;
        await conn.query(
          `INSERT INTO shipping_task_vehicle
            (task_id, task_no, vin, internal_no, vehicle_form, current_warehouse, vehicle_owner, vehicle_status,
             plate_no, order_no, report_no, plan_freight, actual_freight, ship_location,
             vehicle_model, engine_config, cabin_type, create_name, update_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
          [taskId, taskNo, vehicle.vin,
            internalNoVal, vehicleFormVal, currentWarehouseVal, vehicleOwnerVal, vehicleStatusVal,
            plateNoVal,
            vehicle.orderNo,
            vehicle.reportNo ? cutStr(String(vehicle.reportNo).trim(), 64) : null,
            estimatedFreight, shipLocation,
            vehicle.vehicleModel ? cutStr(String(vehicle.vehicleModel).trim(), 64) : null,
            vehicle.engineConfig ? cutStr(String(vehicle.engineConfig).trim(), 64) : null,
            vehicle.cabinType ? cutStr(String(vehicle.cabinType).trim(), 32) : null,
            defaultSystemOperator, defaultSystemOperator]
        );
        const [createdRows] = await conn.query('SELECT * FROM shipping_task WHERE id = ?', [taskId]);
        const createdTask = createdRows[0];
        // 仅自动派单（defaultCarrier 存在）时按派单时刻计算并落库预测到达时间；待派单留空
        const predicted = defaultCarrier
          ? predictedArriveTime(createdTask?.create_time || new Date(), routeMileage ?? plannedMileage)
          : null;
        if (predicted) {
          await conn.query(
            'UPDATE shipping_task SET predicted_arrive_time = ?, system_estimated_arrive_time = ? WHERE id = ?',
            [predicted, predicted, taskId],
          );
        }
        let dispatchPayload = null;
        if (defaultCarrier) {
          await conn.query(
            `INSERT INTO dispatch_record (task_id, task_no, action, carrier_id, batch_no, dispatch_person, dispatch_time, remark, create_name, update_name)
             VALUES (?, ?, 'DISPATCH', ?, NULL, '系统自动', NOW(), ?, ?, ?)`,
            [taskId, taskNo, initCarrierId, `${taskSource} 默认承运商 ${defaultCarrier.carrier_code} 自动派单`, defaultSystemOperator, defaultSystemOperator],
          );
          dispatchPayload = buildSQDispatchPayload(
            { ...createdTask, plate_no: plateNoVal, system_estimated_arrive_time: predicted ?? null },
            defaultCarrier,
          );
        }
        const typeDesc = isValidation ? '验证车' : (isTrial ? '试用车' : '');
        await writeStatusLog(conn, {
          taskId, taskNo, fromStatus: null, toStatus: initStatus, source: taskSource, operator,
          remark: defaultCarrier
            ? `接收${taskSource}${typeDesc}申请（VIN ${vehicle.vin}），自动指派承运商 ${defaultCarrier.carrier_name} 并下发`
            : (vehicle.orderNo
              ? `接收${taskSource}发运申请，订单 ${vehicle.orderNo} 生成待派单任务（VIN ${vehicle.vin}）`
              : `接收${taskSource}${typeDesc}申请，生成待派单任务（VIN ${vehicle.vin}）`),
        });
        tasks.push({
          orderNo: vehicle.orderNo,
          taskNo,
          vin: vehicle.vin,
          status: initStatus,
          carrierCode: defaultCarrier?.carrier_code ?? null,
          carrierName: defaultCarrier?.carrier_name ?? null,
          dispatchPayload,
          created: true,
        });
      }
      return { applyNo, mileage, total: tasks.length, tasks, exceptions };
    });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') throw errDup('订单号或任务单号已存在，请核对后重试');
    throw error;
  }

  const created = result.tasks.filter((task) => task.created).length;
  const feedbackCount = result.exceptions?.length || 0;
  const unchanged = result.tasks.length - created - feedbackCount;
  const first = result.tasks[0];
  ok(res, {
    ...result,
    taskNo: first?.taskNo ?? null,
    orderNo: first?.orderNo ?? null,
  }, feedbackCount
    ? `发运申请接收成功：新建 ${created} 个订单任务，已存在 ${unchanged} 个，反馈异常 ${feedbackCount} 个（待派单起点不一致，未覆盖）`
    : `发运申请接收成功：新建 ${created} 个订单任务，已存在 ${unchanged} 个`);
}));


/* ======================= ② CRM：物流电子签同步 ======================= */
// POST /api/external/esign/sync  （以 VIN 为主键挂电子签号：一签多 VIN vinList/单值 vin，(esignId,VIN) 幂等；更换电子签时该 VIN 旧明细逻辑删除；签署状态全量透传 CRM 原文）
router.post(['/esign/sync', '/crm/esign/sync'], wrap(async (req, res) => {
  const b = req.body || {};
  const esignId = String(b.esignId ?? '').trim();
  if (!esignId) throw errParam('电子签 ID esignId 必填');
  const applyNo = String(b.applyNo ?? '').trim();
  const orderNo = String(b.orderNo ?? '').trim();
  const taskNoParam = String(b.taskNo ?? b.task_no ?? '').trim();
  // 一签多 VIN：vinList/vins 数组优先，兼容单值 vin
  const rawList = Array.isArray(b.vinList ?? b.vins ?? b.vin_list)
    ? (b.vinList ?? b.vins ?? b.vin_list)
    : [b.vinList ?? b.vins ?? b.vin_list ?? b.vin];
  const vinList = [...new Set(rawList.map((v) => String(v ?? '').trim().toUpperCase()).filter(Boolean))];
  if (!vinList.length) throw errParam('VIN 必填：传 vin（单个）或 vinList（一签多 VIN，每个 VIN 一行明细）');
  if (!applyNo && !orderNo && !taskNoParam) throw errParam('须提供订单号 orderNo、发运申请号 applyNo 或任务单号 taskNo');
  const ALLOWED_SIGN_STATUS = new Set([
    '深向-物流:待物流签署',
    '深向-物流:已完成签署',
    '深向-物流-客户:待客户签署',
    '深向-物流-客户:待物流签署',
    '已完成签署',
  ]);
  const signParty = cutStr(String(b.signParty ?? '').trim(), 128) || null;
  const customerHandover = String(signParty || '').includes('客户')
    || Boolean(b.customerName || b.customer_name)
    || String(b.signType || b.sign_type || '').includes('客户');
  const initStatus = normalizeSignStatus(
    cutStr(String(b.signStatus ?? b.sign_status ?? '').trim(), 64),
    customerHandover,
  );
  if (initStatus.startsWith('深向-客户')) throw errParam('不支持深向-客户签署状态');
  if (!ALLOWED_SIGN_STATUS.has(initStatus)) throw errParam(`签署状态不支持：${initStatus}`);

  const stat = { created: 0, replaced: 0, reactivated: 0, skipped: 0 };

  await withTransaction(async (conn) => {
    const consignorName = cutStr(String(b.consignorName ?? b.consignor_name ?? '').trim(), 128) || null;
    const carrierName = cutStr(String(b.carrierName ?? b.carrier_name ?? '').trim(), 128) || null;
    const customerName = customerHandover
      ? (cutStr(String(b.customerName ?? b.customer_name ?? '').trim(), 128) || null)
      : null;
    const signType = cutStr(String(b.signType ?? '物流电子签').trim(), 32) || '物流电子签';
    const triggerNode = cutStr(String(b.triggerNode ?? '').trim(), 64) || null;

    for (const vin of vinList) {
      const [vinRows] = await conn.query(
        'SELECT id, esign_id, deleted, sign_status, party_customer, sign_party, sign_type, task_id FROM esign_record WHERE vin = ? FOR UPDATE',
        [vin]
      );
      const samePair = vinRows.find((r) => r.esign_id === esignId);
      // 同一张电子签已在，或已废弃后不再改状态
      if (samePair) { stat.skipped += 1; continue; }

      // 按 VIN + 订单号/发运申请号匹配任务：vin 查 shipping_task_vehicle 明细表（既有需求 8）
      const [vrows] = await conn.query(
        `SELECT v.task_id, v.task_no, t.apply_no, t.status, t.task_source, t.task_type, t.need_esign
           FROM shipping_task_vehicle v
          JOIN shipping_task t ON t.id = v.task_id AND t.deleted = 0
         WHERE v.vin = ? AND v.deleted = 0
           AND (? = '' OR t.task_no = ?)
           AND (? = '' OR t.order_no = ?)
           AND (? = '' OR t.apply_no = ?)`,
        [vin, taskNoParam, taskNoParam, orderNo, orderNo, applyNo, applyNo]
      );
      if (!vrows.length) throw errNotFound(`VIN ${vin} 未匹配到对应任务，请核对 VIN、订单号、发运申请号或任务单号`);
      if (vrows.length > 1) throw errParam(`VIN ${vin} 对应多个订单任务，请提供订单号 orderNo`);
      const { task_id: taskId, task_no: taskNo, apply_no: matchedApplyNo, status: taskStatus, task_source: taskSource, task_type: taskType, need_esign: needEsign } = vrows[0];
      if (taskType === 'TRIAL') throw errState('试用车任务无需电子签');
      if (taskType === 'VALIDATION') throw errState('验证车任务无需电子签');
      if (taskSource === 'MANUAL' && Number(needEsign) === 0) {
        throw errBiz('当前手工单无需创建电子签');
      }
      const customerPhase = customerHandover
        || initStatus.startsWith('深向-物流-客户')
        || (initStatus === '已完成签署' && Boolean(customerName));
      const logisticsPhase = !customerPhase;
      if (logisticsPhase && !['IN_TRANSIT', 'ARRIVED', 'FINISHED'].includes(taskStatus)) {
        throw errState(`VIN ${vin} 的运单尚未在途，不能同步物流电子签`);
      }
      if (customerPhase && !['ARRIVED', 'FINISHED'].includes(taskStatus)) {
        throw errState(`VIN ${vin} 的运单尚未到达，不能同步客户签字`);
      }
      if (customerPhase) {
        const logisticsDone = vinRows.some((row) => Number(row.deleted) === 0
          && Number(row.task_id) === Number(taskId)
          && !isCustomerEsign(row)
          && row.sign_status === '深向-物流:已完成签署');
        if (!logisticsDone) {
          throw errState(`VIN ${vin} 的物流电子签尚未完成，不能同步客户电子签`);
        }
      }

      // PRD：同申请单号同类型已签署完成时拒收，不可再推同类型新电子签。
      const doneSameKind = vinRows.some((row) => Number(row.deleted) === 0
        && Number(row.task_id) === Number(taskId)
        && isCustomerEsign(row) === customerPhase
        && isTerminalSigned(row.sign_status));
      if (doneSameKind) {
        throw errState(`VIN ${vin} 的同类型电子签已签署完成，不可再推同类型新电子签`);
      }

      // 重推：仅待签中的同类旧单标已废弃。已完成签署 / 深向-物流:已完成签署不再进重推回路。
      const syncedAt = nowStr();
      const sameKind = vinRows.filter((row) => Number(row.deleted) === 0
        && isCustomerEsign(row) === customerPhase
        && canReplaceByResync(row.sign_status, customerPhase));
      for (const old of sameKind) {
        await conn.query(
          "UPDATE esign_record SET sign_status = '已过期/已废弃', update_name = 'CRM 系统' WHERE id = ? AND sign_status <> '已过期/已废弃'",
          [old.id]
        );
        await appendEsignFlow(conn, {
          vin, esignId: old.esign_id, recordId: old.id, status: '已过期/已废弃', eventTime: syncedAt,
        });
        stat.replaced += 1;
      }

      const [inserted] = await conn.query(
        `INSERT INTO esign_record
          (esign_id, task_id, task_no, vin, apply_no, sign_type, trigger_node, sign_party,
           party_consignor, party_carrier, party_customer, initiate_time, sign_status, create_name, update_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, 'CRM 系统', 'CRM 系统')`,
        [esignId, taskId, taskNo, vin, applyNo || matchedApplyNo,
         signType, triggerNode, signParty, consignorName, carrierName, customerName, initStatus]
      );
      await appendReachedStatus(conn, {
        vin, esignId, recordId: inserted.insertId, status: initStatus, hasCustomer: customerPhase, eventTime: syncedAt, startedAt: syncedAt,
      });
      stat.created += 1;
    }
  });

  const parts = [`新增 ${stat.created} 条 VIN 明细`];
  if (stat.replaced) parts.push(`更换 ${stat.replaced} 条`);
  if (stat.reactivated) parts.push(`重新启用 ${stat.reactivated} 条`);
  if (stat.skipped) parts.push(`跳过已存在 ${stat.skipped} 条`);
  ok(res, { esignId, total: vinList.length, signStatus: initStatus, ...stat },
    stat.created + stat.reactivated === 0
      ? `电子签 ${esignId} 全部 ${vinList.length} 条 VIN 明细已同步过，幂等处理直接返回`
      : `电子签 ${esignId} 已同步：${parts.join('，')}，签署状态：${initStatus}`);
}));

/* ======================= ③ CRM：取消前状态查询 ======================= */
// GET /api/external/shipping-tasks/cancel-check?applyNo=
router.get(['/shipping-tasks/cancel-check', '/crm/shipping-tasks/cancel-check'], wrap(async (req, res) => {
  const task = await resolveTask({ orderNo: req.query.orderNo, applyNo: req.query.applyNo, taskNo: req.query.taskNo });
  if (task.task_source === 'MANUAL') {
    ok(res, {
      taskNo: task.task_no,
      status: task.status,
      cancellable: false,
      message: '该任务为 STP 手工创建任务，不支持通过 CRM 取消',
    });
    return;
  }
  const rule = cancelRule(task.status);
  ok(res, { taskNo: task.task_no, status: task.status, cancellable: rule.cancellable, message: rule.message });
}));

/* ======================= ③-B CRM：发运任务状态查询 & 起终点变更同步 ======================= */
// GET /api/external/shipping-tasks/status?applyNo=&vin=&taskNo=
router.get(['/shipping-tasks/status', '/crm/shipping-tasks/status'], wrap(async (req, res) => {
  const applyNo = String(req.query.applyNo ?? '').trim();
  const vin = String(req.query.vin ?? '').trim().toUpperCase();
  const taskNo = String(req.query.taskNo ?? '').trim();
  const orderNo = String(req.query.orderNo ?? '').trim();
  let task = null;
  if (applyNo && vin) {
    const rows = await query(
      `SELECT t.* FROM shipping_task t
       INNER JOIN shipping_task_vehicle v ON v.task_id = t.id AND v.deleted = 0
       WHERE t.apply_no = ? AND UPPER(v.vin) = ? AND t.deleted = 0 LIMIT 1`,
      [applyNo, vin],
    );
    task = rows[0] || null;
  }
  if (!task) {
    task = await resolveTask({ orderNo, applyNo, taskNo });
  }
  if (!task) throw errNotFound('未找到匹配的发运任务');
  ok(res, {
    taskNo: task.task_no,
    applyNo: task.apply_no,
    taskType: task.task_type,
    status: task.status,
    canEditRoute: ['WAIT_DISPATCH', 'DISPATCHED', 'CARRIER_ACCEPTED'].includes(task.status),
  });
}));

// POST /api/external/shipping-tasks/route-sync  （CRM 起终点变更同步，不写入运输时间轴）
router.post(['/shipping-tasks/route-sync', '/crm/shipping-tasks/route-sync'], wrap(async (req, res) => {
  const b = req.body || {};
  const applyNo = String(b.applyNo ?? '').trim();
  const vin = String(b.vin ?? '').trim().toUpperCase();
  if (!applyNo) throw errParam('CRM 发运申请号 applyNo 必填');
  if (!vin) throw errParam('VIN 车架号 vin 必填');

  const result = await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT t.*, v.id AS vehicle_id, v.vin, v.plate_no
         FROM shipping_task t
         INNER JOIN shipping_task_vehicle v ON v.task_id = t.id AND v.deleted = 0
        WHERE t.apply_no = ? AND UPPER(v.vin) = ? AND t.deleted = 0
        LIMIT 1 FOR UPDATE`,
      [applyNo, vin],
    );
    if (!rows.length) throw errNotFound(`未找到发运申请 ${applyNo} 下 VIN ${vin} 的任务`);
    const task = rows[0];
    if (!['WAIT_DISPATCH', 'DISPATCHED', 'CARRIER_ACCEPTED'].includes(task.status)) {
      throw errState(`当前任务状态（${task.status}）不允许修改起终点，仅提车前可改`);
    }

    const pickupArea = b.pickupArea !== undefined ? normalizeRegion(b.pickupArea) : task.pickup_area;
    const pickupAddress = b.pickupAddress !== undefined ? (cutStr(String(b.pickupAddress ?? '').trim(), 255) || task.pickup_address) : task.pickup_address;
    const pickupContact = b.pickupContact !== undefined ? (cutStr(String(b.pickupContact ?? '').trim(), 64) || null) : task.pickup_contact;
    const pickupPhone = b.pickupPhone !== undefined ? assertPhone(b.pickupPhone, { label: '提车联系电话 pickupPhone', required: false }) : task.pickup_phone;
    const startLongitude = b.startLongitude !== undefined && b.startLongitude !== null && b.startLongitude !== '' ? Number(b.startLongitude) : task.start_longitude;
    const startLatitude = b.startLatitude !== undefined && b.startLatitude !== null && b.startLatitude !== '' ? Number(b.startLatitude) : task.start_latitude;

    const deliveryArea = b.deliveryArea !== undefined ? normalizeRegion(b.deliveryArea) : task.delivery_area;
    const deliveryAddress = b.deliveryAddress !== undefined ? (cutStr(String(b.deliveryAddress ?? '').trim(), 255) || task.delivery_address) : task.delivery_address;
    const receiverName = b.receiverName !== undefined ? (cutStr(String(b.receiverName ?? '').trim(), 64) || null) : task.receiver_name;
    const receiverPhone = b.receiverPhone !== undefined ? assertPhone(b.receiverPhone, { label: '接车人电话 receiverPhone', required: false }) : task.receiver_phone;
    const endLongitude = b.endLongitude !== undefined && b.endLongitude !== null && b.endLongitude !== '' ? Number(b.endLongitude) : task.end_longitude;
    const endLatitude = b.endLatitude !== undefined && b.endLatitude !== null && b.endLatitude !== '' ? Number(b.endLatitude) : task.end_latitude;

    const rawMileage = b.latestMileage ?? b.mileage;
    const mileage = rawMileage !== undefined && rawMileage !== null && rawMileage !== '' ? Number(rawMileage) : task.mileage;
    const rawFreight = b.latestFreight ?? b.planFreight;
    const planFreight = rawFreight !== undefined && rawFreight !== null && rawFreight !== '' ? assertAmount(rawFreight, { label: '最新运费' }) : task.plan_freight;
    const crmPlanFreight = rawFreight !== undefined && rawFreight !== null && rawFreight !== '' ? planFreight : task.crm_plan_freight;

    await conn.query(
      `UPDATE shipping_task
          SET pickup_area = ?, pickup_address = ?, pickup_contact = ?, pickup_phone = ?,
              start_longitude = ?, start_latitude = ?,
              delivery_area = ?, delivery_address = ?, receiver_name = ?, receiver_phone = ?,
              end_longitude = ?, end_latitude = ?,
              mileage = ?, route_mileage = ?, plan_freight = ?, crm_plan_freight = ?,
              version = version + 1, update_name = 'CRM 系统'
        WHERE id = ? AND version = ?`,
      [
        pickupArea, pickupAddress, pickupContact, pickupPhone,
        startLongitude, startLatitude,
        deliveryArea, deliveryAddress, receiverName, receiverPhone,
        endLongitude, endLatitude,
        mileage, mileage ?? task.route_mileage, planFreight, crmPlanFreight,
        task.id, task.version,
      ],
    );
    if (rawFreight !== undefined && rawFreight !== null && rawFreight !== '') {
      await conn.query(
        'UPDATE shipping_task_vehicle SET plan_freight = ?, update_name = ? WHERE id = ?',
        [planFreight, 'CRM 系统', task.vehicle_id],
      );
    }

    let sqSyncPayload = null;
    if (task.carrier_id) {
      const [crows] = await conn.query('SELECT * FROM carrier WHERE id = ? AND deleted = 0 LIMIT 1', [task.carrier_id]);
      if (crows.length) {
        sqSyncPayload = buildSQDispatchPayload(
          {
            ...task,
            pickup_area: pickupArea,
            pickup_address: pickupAddress,
            pickup_contact: pickupContact,
            pickup_phone: pickupPhone,
            start_longitude: startLongitude,
            start_latitude: startLatitude,
            delivery_area: deliveryArea,
            delivery_address: deliveryAddress,
            receiver_name: receiverName,
            receiver_phone: receiverPhone,
            end_longitude: endLongitude,
            end_latitude: endLatitude,
          },
          crows[0],
        );
      }
    }

    return {
      taskNo: task.task_no,
      applyNo,
      vin,
      status: task.status,
      mileage,
      planFreight,
      sqSynced: Boolean(sqSyncPayload),
      sqSyncPayload,
    };
  });

  ok(res, result, '起终点变更同步成功');
}));

/* ======================= ④ 狮桥：电子签签收回执确认（幂等） ======================= */
// 整签状态汇总（一签多 VIN）：全部已完成签署→已完成签署；否则取第一条明细的当前状态（CRM 原文）
function esignRollupStatus(rows) {
  if (!rows.length) return '未签署';
  if (rows.every((r) => r.sign_status === '已完成签署')) return '已完成签署';
  return rows[0].sign_status;
}

// POST /api/external/esign/receipt-sync  （整签全部 VIN 明细行回写 receipt_time）
router.post(['/esign/receipt-sync', '/sq/esign/receipt-sync'], wrap(async (req, res) => {
  const b = req.body || {};
  const esignId = String(b.esignId ?? '').trim();
  if (!esignId) throw errParam('电子签 ID esignId 必填');
  const receiptTime = parseDateTime(b.receiptTime, '签收时间 receiptTime');
  assertNotFuture(receiptTime, '签收时间 receiptTime');
  const operator = cutStr(String(b.operator ?? '').trim(), 64) || '狮桥物流';

  const result = await withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM esign_record WHERE esign_id = ? AND deleted = 0 ORDER BY id FOR UPDATE', [esignId]);
    if (!rows.length) throw errNotFound(`电子签 ${esignId} 不存在`);
    const effectiveReceiptTime = rows[0].receipt_time || receiptTime || nowStr();
    const missing = rows.filter((r) => !r.receipt_time);
    if (missing.length) {
      await conn.query(
        'UPDATE esign_record SET receipt_time = ?, update_name = ? WHERE esign_id = ? AND receipt_time IS NULL AND deleted = 0',
        [effectiveReceiptTime, operator, esignId]
      );
    }
    return {
      esignId,
      signStatus: esignRollupStatus(rows),
      receiptTime: effectiveReceiptTime,
      idempotent: missing.length === 0,
    };
  });
  ok(res, result, result.idempotent ? '电子签回执已确认，幂等处理直接返回' : '电子签回执确认成功');
}));

/* ======================= ⑥ CRM：送车发运申请取消 ======================= */
// POST /api/external/shipping-tasks/cancel （按取消规则；关联待签署电子签置 CANCELLED）
router.post(['/shipping-tasks/cancel', '/crm/shipping-tasks/cancel'], wrap(async (req, res) => {
  const b = req.body || {};
  // CRM 操作人账号：随取消推送，状态日志「操作人」展示用；缺省记「CRM 系统」
  const operator = cutStr(String(b.operator ?? '').trim(), 64) || 'CRM 系统';
  const result = await withTransaction(async (conn) => {
    const task = await lockTaskByRef(conn, { orderNo: b.orderNo, applyNo: b.applyNo, taskNo: b.taskNo });
    if (task.task_source === 'MANUAL') {
      throw errBiz('手工创建任务不支持通过 CRM 接口取消，请在 STP 管理端取消');
    }
    const rule = cancelRule(task.status);

    // 幂等：已取消的任务重复取消直接成功返回
    if (rule.done) {
      return { taskNo: task.task_no, status: 'CANCELLED', idempotent: true };
    }
    // 不可取消：D0001 按规则拦截（契约 3.1 取消规则）
    if (!rule.cancellable) throw errState(rule.message);

    const cancelReason = cutStr(String(b.cancelReason ?? '').trim() || 'CRM 发起取消（发运转自提）', 255);
    await conn.query(
      `UPDATE shipping_task SET status = 'CANCELLED', cancel_reason = ?, cancel_time = NOW(),
              version = version + 1, update_name = 'CRM 系统'
        WHERE id = ? AND version = ?`,
      [cancelReason, task.id, task.version]
    );
    // 任务取消不改动电子签签署状态：台账保留 CRM 最后一次推送的原文状态
    await writeStatusLog(conn, {
      taskId: task.id, taskNo: task.task_no, fromStatus: task.status, toStatus: 'CANCELLED',
      source: 'CRM', operator,
      remark: `CRM同步取消：${cancelReason}`,
    });
    return { taskNo: task.task_no, status: 'CANCELLED', idempotent: false };
  });

  ok(res, result, result.idempotent ? '该任务已取消，幂等处理直接返回' : '任务已取消');
}));

/* ======================= ⑧ WMS：出库状态同步 ======================= */
// POST /api/external/wms/outbound-status
//   PICKED→OUTBOUND→IN_TRANSIT（司机先办提车、仓库后出库，出库完成后直接进入在途）；回填 outbound_date；
//   未提车不可出库；重复回传（已出库及之后）仅补记日志，幂等不回退。
router.post('/wms/outbound-status', wrap(async (req, res) => {
  const b = req.body || {};
  const outboundDateOnly = isDateOnly(b.outboundTime);
  const outboundTime = parseDateTime(b.outboundTime, '出库时间 outboundTime');
  assertNotFuture(outboundTime, '出库时间 outboundTime');

  let refreshTaskId = null;
  const result = await withTransaction(async (conn) => {
    const task = await lockTaskByRef(conn, { orderNo: b.orderNo, applyNo: b.applyNo, taskNo: b.taskNo });
    refreshTaskId = task.id;
    if (task.task_type === 'TRIAL') throw errState('试用车任务无 WMS 出库交互');
    if (task.task_type === 'VALIDATION') throw errState('验证车任务无 WMS 出库交互');
    if (task.task_source === 'MANUAL') {
      throw errBiz('手工创建任务不与 WMS 对接出库');
    }

    // 正常链：已提车 → 已出库 → 在途（提车在前、出库在后，出库完成即发车进入在途）
    if (task.status === 'PICKED') {
      assertNotBefore(outboundTime, task.ship_time, {
        label: '出库时间',
        prevLabel: '提车发运时间',
        dateOnly: outboundDateOnly,
      });
      await conn.query(
        `UPDATE shipping_task SET status = 'IN_TRANSIT', outbound_date = COALESCE(?, NOW()), version = version + 1, update_name = 'WMS 系统'
          WHERE id = ? AND version = ?`,
        [outboundTime, task.id, task.version]
      );
      await writeStatusLog(conn, {
        taskId: task.id, taskNo: task.task_no, fromStatus: 'PICKED', toStatus: 'OUTBOUND',
        source: 'WMS', operator: 'WMS 系统', remark: 'WMS出库回传，车辆已出库',
      });
      await writeStatusLog(conn, {
        taskId: task.id, taskNo: task.task_no, fromStatus: 'OUTBOUND', toStatus: 'IN_TRANSIT',
        source: 'WMS', operator: 'WMS 系统', remark: '出库完成，车辆已进入在途运输',
      });
      return { taskNo: task.task_no, status: 'IN_TRANSIT', message: '出库回传成功，任务状态：在途' };
    }

    // 未办提车：司机须先确认提车（发运），仓库方可出库
    if (task.status === 'CARRIER_ACCEPTED') {
      throw errState('司机尚未办理提车，提车确认后方可出库');
    }

    // 幂等：出库重复回传/晚到回传（已出库及之后）仅补记日志，不回退状态
    if (['OUTBOUND', 'IN_TRANSIT', 'ARRIVED', 'FINISHED'].includes(task.status)) {
      if (!task.outbound_date && outboundTime) {
        await conn.query('UPDATE shipping_task SET outbound_date = ?, update_name = ? WHERE id = ?', [outboundTime, 'WMS 系统', task.id]);
      }
      await writeStatusLog(conn, {
        taskId: task.id, taskNo: task.task_no, fromStatus: task.status, toStatus: task.status,
        source: 'WMS', operator: 'WMS 系统', remark: 'WMS出库状态重复回传，幂等处理仅补记日志',
      });
      return { taskNo: task.task_no, status: task.status, message: '出库状态重复回传，幂等处理仅补记日志' };
    }

    // WAIT_DISPATCH / DISPATCHED / CANCELLED：WMS 不应回传出库（任务未派发/未接单或已取消）
    throw errState(`当前任务状态不允许出库回传（${task.status}），需司机提车后方可出库`);
  });

  scheduleRemainingRefresh(refreshTaskId);
  ok(res, result, result.message);
}));


/* ======================= ⑩ 狮桥：司机信息同步（身份证号 UPSERT，支持单条/批量） ======================= */
/**
 * 入参归一化：兼容 camelCase（狮桥标准）与 snake_case（内部管理接口同款）两种命名
 * 同义字段 camelCase 优先，便于既有对接零改动迁移
 */
function normalizeDriverInput(raw) {
  const pick = (...keys) => {
    for (const k of keys) {
      const v = raw[k];
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return undefined;
  };
  return {
    externalDriverId: pick('externalDriverId', 'external_driver_id'),
    driverName: pick('driverName', 'driver_name', 'name'),
    phone: pick('phone'),
    idCard: pick('idCard', 'id_card'),
    licenseNo: pick('licenseNo', 'license_no'),
    licenseType: pick('licenseType', 'license_type'),
    licenseValidFrom: pick('licenseValidFrom', 'license_valid_from'),
    licenseValidTo: pick('licenseValidTo', 'license_valid_to'),
    externalCarrierId: pick('externalCarrierId', 'external_carrier_id'),
    carrierId: pick('carrierId', 'carrier_id'),
    carrierIds: pick('carrierIds', 'carrier_ids'),
  };
}

/**
 * 单条司机同步：校验 + 按承运商 UPSERT，调用方需提供事务连接
 * 司机档案按承运商隔离：carrierIds 有几家就维护几份档案
 * 匹配按手机号：一个手机号一份档案。同身份证换手机号则新建，不覆盖另一份档案。
 */
async function syncOneDriver(conn, raw) {
  const b = normalizeDriverInput(raw);
  const driverName = String(b.driverName ?? '').trim();
  if (!driverName) throw errParam('司机姓名 driverName 必填');
  const phone = assertPhone(b.phone, { label: '手机号 phone', mobileOnly: true });
  const idCard = assertIdCard(b.idCard, { label: '身份证号 idCard' });
  const licenseNo = b.licenseNo ? cutStr(String(b.licenseNo).trim(), 32) : null;
  const licenseType = b.licenseType ? cutStr(String(b.licenseType).trim(), 8) : null;
  const validFrom = b.licenseValidFrom ? String(b.licenseValidFrom).trim() : null;
  const validTo = b.licenseValidTo ? String(b.licenseValidTo).trim() : null;
  // 第三方司机ID（外部系统主键）：用工方视角下唯一，按承运商各自维护
  const externalDriverId = b.externalDriverId ? cutStr(String(b.externalDriverId).trim(), 64) : null;

  // 承运商：carrierIds 数组 > carrierId > externalCarrierId；都未传时沿用已有档案的归属
  let carrierIds = Array.isArray(b.carrierIds)
    ? b.carrierIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (!carrierIds.length) {
    let carrierId = b.carrierId === undefined || b.carrierId === null || b.carrierId === '' ? null : Number(b.carrierId);
    const externalCarrierId = b.externalCarrierId ? String(b.externalCarrierId).trim() : null;
    if (carrierId === null && externalCarrierId) {
      const [crows] = await conn.query('SELECT id FROM carrier WHERE external_carrier_id = ? AND deleted = 0', [externalCarrierId]);
      if (!crows.length) throw errNotFound(`第三方承运商ID ${externalCarrierId} 对应的承运商不存在`);
      carrierId = Number(crows[0].id);
    }
    if (carrierId !== null) carrierIds = [carrierId];
  }
  if (!carrierIds.length) {
    const [known] = await conn.query(
      `SELECT carrier_id FROM driver
        WHERE deleted = 0 AND (id_card = ?${externalDriverId ? ' OR external_driver_id = ?' : ''})
        LIMIT 1`,
      externalDriverId ? [idCard, externalDriverId] : [idCard]
    );
    if (known.length) carrierIds = [known[0].carrier_id];
  }
  if (!carrierIds.length) {
    throw errParam('司机同步必须指定所属承运商（carrierId / carrierIds / externalCarrierId）');
  }

  const boundNames = [];
  const driverIds = [];
  let created = false;
  let returnedIdCard = idCard;
  for (const carrierId of [...new Set(carrierIds)]) {
    const [crows] = await conn.query('SELECT id, carrier_name FROM carrier WHERE id = ? AND deleted = 0', [carrierId]);
    if (!crows.length) throw errNotFound(`承运商不存在（ID: ${carrierId}）`);
    boundNames.push(crows[0].carrier_name);

    const [byPhone] = await conn.query(
      'SELECT * FROM driver WHERE phone = ? AND deleted = 0 FOR UPDATE',
      [phone]
    );
    const mine = byPhone.find((row) => Number(row.carrier_id) === Number(carrierId));
    if (byPhone.length && !mine) {
      throw errBiz(`手机号 ${phone} 已有司机档案，一个手机号只能有一份档案`);
    }

    let driverId;
    if (mine) {
      // 更新：姓名以狮桥为准，身份证号不变；未传的驾驶证有效期保留原值
      driverId = mine.id;
      returnedIdCard = mine.id_card || returnedIdCard;
      await conn.query(
        `UPDATE driver SET driver_name = ?, phone = ?, license_no = COALESCE(?, license_no), license_type = COALESCE(?, license_type),
                license_valid_from = COALESCE(?, license_valid_from), license_valid_to = COALESCE(?, license_valid_to),
                external_driver_id = COALESCE(?, external_driver_id), source = 2, update_name = '狮桥物流'
          WHERE id = ?`,
        [cutStr(driverName, 64), phone, licenseNo, licenseType, validFrom, validTo, externalDriverId, driverId]
      );
    } else {
      if (!validFrom) throw errParam('新增司机时驾驶证有效期自 licenseValidFrom 必填');
      if (!validTo) throw errParam('新增司机时驾驶证有效期至 licenseValidTo 必填');
      if (validFrom > validTo) throw errParam('驾驶证有效期起不能晚于有效期至');
      const [r] = await conn.query(
        `INSERT INTO driver (driver_name, external_driver_id, phone, id_card, carrier_id, license_no, license_type, license_valid_from, license_valid_to, source, status, create_name, update_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 2, 1, '狮桥物流', '狮桥物流')`,
        [cutStr(driverName, 64), externalDriverId, phone, idCard, carrierId, licenseNo, licenseType, validFrom, validTo]
      );
      driverId = r.insertId;
      created = true;
    }
    driverIds.push(driverId);
    await ensureDriverAccount(conn, { driverId, driverName, phone, carrierId, operator: '狮桥物流' });
  }

  return {
    driverId: driverIds[0],
    driverIds,
    idCard: returnedIdCard,
    externalDriverId,
    created,
    carrierBound: boundNames.join('、'),
  };
}

const DRIVER_SYNC_BATCH_MAX = 200;

// POST /api/external/drivers/sync
//   单条：body 为司机对象（兼容原结构）
//   批量：body 为数组，或 { drivers: [...] }；逐条独立事务，单条失败不影响其余
router.post(['/drivers/sync', '/sq/drivers/sync', '/sq/drivers/batch-sync'], wrap(async (req, res) => {
  const b = req.body || {};
  const batch = Array.isArray(b) ? b : (Array.isArray(b.drivers) ? b.drivers : null);

  if (!batch) {
    const result = await withTransaction((conn) => syncOneDriver(conn, b));
    return ok(res, {
      driverId: result.driverId,
      externalDriverId: result.externalDriverId,
      idCard: result.idCard,
      created: result.created,
      carrierBound: result.carrierBound,
    }, result.created ? '司机同步成功，已新增' : '司机同步成功，已更新');
  }

  if (!batch.length) throw errParam('批量同步 drivers 不能为空');
  if (batch.length > DRIVER_SYNC_BATCH_MAX) throw errParam(`单次批量同步最多 ${DRIVER_SYNC_BATCH_MAX} 条`);

  const results = [];
  for (let i = 0; i < batch.length; i += 1) {
    const item = batch[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      results.push({ index: i + 1, success: false, code: 'A0001', message: `第 ${i + 1} 条数据格式不正确，应为司机对象` });
      continue;
    }
    try {
      const r = await withTransaction((conn) => syncOneDriver(conn, item));
      results.push({
        index: i + 1,
        success: true,
        code: '00000',
        message: r.created ? '新增成功' : '更新成功',
        driverId: r.driverId,
        externalDriverId: r.externalDriverId,
        idCard: r.idCard,
        created: r.created,
        carrierBound: r.carrierBound,
      });
    } catch (err) {
      const dup = err.code === 'ER_DUP_ENTRY';
      const bizCode = dup ? 'A0002' : (/^[A-D]\d{4}$/.test(String(err.code ?? '')) ? err.code : 'B0001');
      const msg = dup ? '第三方司机ID或身份证号已存在' : (err.message || '同步失败');
      results.push({
        index: i + 1,
        success: false,
        code: bizCode,
        message: msg,
        externalDriverId: item.externalDriverId ?? null,
        idCard: item.idCard ?? null,
      });
    }
  }

  const success = results.filter((r) => r.success).length;
  const created = results.filter((r) => r.success && r.created).length;
  const failed = results.length - success;
  ok(res, {
    total: results.length,
    success,
    created,
    updated: success - created,
    failed,
    results,
  }, `批量司机同步完成：成功 ${success} 条，失败 ${failed} 条`);
}));

/* ======================= ⑪ 狮桥：在途点位上报 ======================= */
// POST /api/external/tracking/report
// 狮桥按固定频率回传车辆位置：写 transport_track，不推进任务状态（出库完成即进入在途）。
// 仅已提车/已出库/在途任务可上报；上报时间不得晚于当前时间、不得早于上次上报。
// 同一上报时间与坐标重复推送按幂等返回，不重复写轨迹。
router.post(['/tracking/report', '/sq/tracking/report'], wrap(async (req, res) => {
  const b = req.body || {};

  const longitude = Number(b.longitude);
  const latitude = Number(b.latitude);
  if (b.longitude === undefined || b.longitude === null || b.longitude === '' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw errParam('经度 longitude 必填，取值 -180 ~ 180');
  }
  if (b.latitude === undefined || b.latitude === null || b.latitude === '' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw errParam('纬度 latitude 必填，取值 -90 ~ 90');
  }
  const locationDesc = cutStr(String(b.locationDesc ?? '').trim(), 255) || '位置更新';
  const speed = assertAmount(b.speed, { label: '时速 speed', required: false });
  const reportTime = parseDateTime(b.reportTime, '上报时间 reportTime');
  assertNotFuture(reportTime, '上报时间 reportTime');

  let refreshTaskId = null;
  let newTrackId = null;
  const result = await withTransaction(async (conn) => {
    const task = await lockTaskByRef(conn, { orderNo: b.orderNo, applyNo: b.applyNo, taskNo: b.taskNo });

    if (['WAIT_DISPATCH', 'DISPATCHED', 'CARRIER_ACCEPTED'].includes(task.status)) {
      throw errState(`当前任务状态不允许上报位置（${task.status}），车辆尚未提车`);
    }
    if (['ARRIVED', 'FINISHED', 'CANCELLED', 'ABNORMAL_END'].includes(task.status)) {
      throw errState(`当前任务状态不允许上报位置（${task.status}），运输已结束`);
    }

    const reportAt = reportTime || nowStr();
    const [lastRows] = await conn.query(
      'SELECT transport_no, longitude, latitude, report_time FROM transport_track WHERE task_id = ? AND deleted = 0 ORDER BY report_time DESC, id DESC LIMIT 1 FOR UPDATE',
      [task.id]
    );
    const last = lastRows[0] || null;
    if (last && reportAt < String(last.report_time)) {
      throw errBiz(`上报时间（${reportAt}）不能早于上次上报时间（${last.report_time}）`);
    }
    if (last && reportAt === String(last.report_time)
      && Number(last.longitude) === longitude && Number(last.latitude) === latitude) {
      return { transportNo: last.transport_no, reportTime: last.report_time, status: task.status, idempotent: true };
    }

    // 运输单号规则：SQ+yyyyMMdd+任务id补零4位
    const transportNo = `SQ${localDateStr().replace(/-/g, '')}${String(task.id).padStart(4, '0')}`;
    const [inserted] = await conn.query(
      `INSERT INTO transport_track
        (task_id, task_no, transport_no, longitude, latitude, location_desc, speed, report_time, create_name, update_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '狮桥物流', '狮桥物流')`,
      [task.id, task.task_no, transportNo, longitude, latitude, locationDesc, speed, reportAt]
    );
    newTrackId = inserted.insertId;
    refreshTaskId = task.id;
    return { transportNo, reportTime: reportAt, status: task.status, idempotent: false };
  });

  if (newTrackId) {
    try {
      await planTrackRoute(newTrackId);
    } catch (error) {
      console.error(`[轨迹路线] 上报点 ${newTrackId} 规划失败：${error.message}`);
    }
  }
  scheduleRemainingRefresh(refreshTaskId);
  ok(res, result, result.idempotent ? '重复上报，幂等处理直接返回' : '位置上报成功');
}));

router.post(['/shipping-tasks/exception', '/sq/shipping-tasks/exception'], wrap(async (req, res) => {
  const b = req.body || {};
  const requestNo = String(b.requestNo || '').trim();
  const exceptionType = String(b.exceptionType || '').trim();
  const reason = String(b.reason || '').trim();
  const reporter = cutStr(String(b.reporter || '').trim(), 64) || null;
  if (!requestNo) throw errParam('请求编号 requestNo 必填');
  if (requestNo.length > 64) throw errParam('请求编号 requestNo 不能超过 64 字');
  if (!exceptionType) throw errParam('异常类型 exceptionType 必填');
  if (exceptionType.length > 64) throw errParam('异常类型 exceptionType 不能超过 64 字');
  if (!EXCEPTION_TYPES.includes(exceptionType)) throw errParam(`异常类型仅支持${EXCEPTION_TYPES.join('、')}`);
  if (b.delayDays === undefined || b.delayDays === null || b.delayDays === ''
    || !Number.isFinite(Number(b.delayDays)) || Number(b.delayDays) < 0
    || Math.round(Number(b.delayDays) * 2) !== Number(b.delayDays) * 2) {
    throw errParam('申报延期天数 delayDays 必须为大于或等于 0 的半天的整数倍');
  }
  if (!reason) throw errParam('异常原因 reason 必填');
  if (reason.length > 500) throw errParam('异常原因 reason 不能超过 500 字');
  const reportTime = parseDateTime(b.reportTime, '上报时间 reportTime');
  if (!reportTime) throw errParam('上报时间 reportTime 必填');
  assertNotFuture(reportTime, '上报时间 reportTime');
  if (b.attachments !== undefined && !Array.isArray(b.attachments)) throw errParam('异常附件 attachments 必须为地址数组');
  const attachments = (b.attachments || []).map((item) => String(item || '').trim()).filter(Boolean);
  if (attachments.some((item) => !/^https?:\/\//i.test(item) && !item.startsWith('/static/'))) {
    throw errParam('异常附件 attachments 仅支持 http(s) 或站内文件地址');
  }

  const result = await withTransaction(async (conn) => {
    const [existingRows] = await conn.query(
      `SELECT e.*, t.task_no FROM transport_exception e
       LEFT JOIN shipping_task t ON t.id = e.task_id
       WHERE e.request_no = ? FOR UPDATE`,
      [requestNo]
    );
    if (existingRows.length) return { ...existingRows[0], idempotent: true };
    const task = await lockTaskByRef(conn, { orderNo: b.orderNo, applyNo: b.applyNo, taskNo: b.taskNo });
    if (!PRE_ARRIVAL_TASK_STATUSES.includes(task.status)) {
      throw errState('任务已到达或已结束，不允许再上报运输异常');
    }
    const reportNo = await nextSeq('YC', conn);
    const [inserted] = await conn.query(
      `INSERT INTO transport_exception
        (report_no, request_no, task_id, exception_type, delay_days, reason, reporter, report_time, attachments)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [reportNo, requestNo, task.id, exceptionType, Number(b.delayDays), reason, reporter, reportTime, attachments.length ? JSON.stringify(attachments) : null]
    );
    return {
      id: inserted.insertId,
      report_no: reportNo,
      request_no: requestNo,
      task_id: task.id,
      task_no: task.task_no,
      exception_type: exceptionType,
      delay_days: Number(b.delayDays),
      status: 'PENDING',
      report_time: reportTime,
      version: 0,
      idempotent: false,
    };
  });

  ok(res, {
    id: result.id,
    reportNo: result.report_no,
    requestNo: result.request_no,
    taskId: result.task_id,
    taskNo: result.task_no,
    exceptionType: result.exception_type,
    delayDays: Number(result.delay_days),
    status: result.status,
    reportTime: result.report_time,
    version: Number(result.version),
    idempotent: Boolean(result.idempotent),
  }, result.idempotent ? '重复上报，返回首次处理结果' : '异常上报成功，等待 STP 审批');
}));

/* ======================= ⑫ 承运商通用：任务状态回传（状态机校验推进） ======================= */
// ⑫ 承运商通用：任务状态回传（按状态拆分为四个接口，均走同一状态机与时间校验）
//   通用运单状态回传接口：狮桥物流及其他承运商/三方物流供应商均可调用。
//   可选 carrierName 标识回传承运商（须与任务当前承运商一致，防串单）；
//   不传按狮桥物流留痕（兼容既有对接）。
//   POST /shipping-tasks/accept  承运商接单并指派司机：DISPATCHED→CARRIER_ACCEPTED，回填 driver_id；
//                                可提供承运单号、计划提车日期和预计到达时间；任务尚无计划提车日期时接单必填
//   POST /shipping-tasks/cancel-accept  取消接单：CARRIER_ACCEPTED→DISPATCHED，清除司机与接单回填信息
//   POST /shipping-tasks/pickup  司机确认提车（=发运，含车辆照片 photos）：
//                                CARRIER_ACCEPTED→PICKED 回填 ship_time（发运时间），待仓库出库；
//                                可选 actualPickupDate 实际提车日期（允许早于计划提车日期，不得晚于今天）；
//                                之后重复回传仅补记日志（幂等不回退）
//   POST /shipping-tasks/arrive  司机到达：IN_TRANSIT→ARRIVED 回填 arrive_time，生成 YF 运费单（FOR UPDATE 幂等）；
//                                可选 actualFreight/mileage/arriveTime，到达照片 photos 结构化写 status_log.photos；
//                                mileage 覆盖 CRM 下发里程，缺省沿用任务里程；
//                                一车一单，vehicles 兼容传入但仅允许 1 台且须一致；缺省按计划运费生成；
//                                时间须晚于提车/出库时间且不得晚于当前时间
//   POST /shipping-tasks/finish  司机完结：ARRIVED→FINISHED 回填 finish_time，同步运费单 finish_time；
//                                交接照片 photos 结构化写 status_log.photos；当前时间须晚于到达时间
async function runStatusAction(req, action) {
  const b = req.body || {};
  let newArrivalTrackId = null;

  const result = await withTransaction(async (conn) => {
    const task = await lockTaskByRef(conn, { orderNo: b.orderNo, applyNo: b.applyNo, taskNo: b.taskNo });

    // ---- 回传方身份（通用接口：任意承运商/三方物流可调）----
    // 优先 carrierId → externalCarrierId → carrierCode → carrierName，并校验与任务承运商一致。
    let operatorName = '狮桥物流'; // 未传身份按狮桥留痕（兼容既有对接）
    let logSource = 'SQ';
    const carrierIdParam = b.carrierId === undefined || b.carrierId === null || b.carrierId === '' ? null : Number(b.carrierId);
    const externalCarrierIdParam = b.externalCarrierId ? String(b.externalCarrierId).trim() : null;
    const carrierCodeParam = String(b.carrierCode ?? '').trim();
    const carrierNameParam = String(b.carrierName ?? '').trim();
    if (carrierIdParam !== null || externalCarrierIdParam || carrierCodeParam || carrierNameParam) {
      let crows = [];
      if (carrierIdParam !== null) {
        [crows] = await conn.query('SELECT * FROM carrier WHERE id = ? AND deleted = 0', [carrierIdParam]);
        if (!crows.length) throw errNotFound(`承运商不存在（ID: ${carrierIdParam}）`);
      } else if (externalCarrierIdParam) {
        [crows] = await conn.query('SELECT * FROM carrier WHERE external_carrier_id = ? AND deleted = 0', [externalCarrierIdParam]);
        if (!crows.length) throw errNotFound(`第三方承运商ID ${externalCarrierIdParam} 对应的承运商不存在`);
      } else if (carrierCodeParam) {
        [crows] = await conn.query('SELECT * FROM carrier WHERE carrier_code = ? AND deleted = 0', [carrierCodeParam]);
        if (!crows.length) throw errNotFound(`承运商编码 ${carrierCodeParam} 对应的承运商不存在`);
      } else {
        [crows] = await conn.query('SELECT * FROM carrier WHERE carrier_name = ? AND deleted = 0', [carrierNameParam]);
        if (!crows.length) throw errNotFound(`承运商不存在：${carrierNameParam}`);
      }
      const carrierRow = crows[0];
      if (action === 'ACCEPT' && task.status === 'DISPATCHED' && Number(carrierRow.status) !== 1) {
        throw errBiz(`该承运商已停用，不可接单：${carrierRow.carrier_name}`);
      }
      if (task.carrier_id && Number(task.carrier_id) !== Number(carrierRow.id)) {
        throw errBiz(`回传方（${carrierRow.carrier_name}）与任务当前承运商不一致，不可回传`);
      }
      operatorName = carrierRow.carrier_name;
      logSource = 'CARRIER';
    } else if (b.operator) {
      operatorName = cutStr(String(b.operator).trim(), 64) || operatorName;
    }

    if (action === 'CANCEL_ACCEPT') {
      if (task.status === 'DISPATCHED') {
        return { taskNo: task.task_no, status: task.status, message: '任务已处于已派单状态，取消接单幂等返回' };
      }
      if (task.status !== 'CARRIER_ACCEPTED') throw errState('仅「承运商已接单」状态可以取消接单');
      const cancelReason = cutStr(String(b.cancelReason ?? b.remark ?? '').trim(), 255) || '承运商取消接单';
      await conn.query(
        `UPDATE shipping_task
            SET status = 'DISPATCHED', driver_id = NULL, transport_no = NULL,
                plan_pickup_date = NULL, estimated_arrive_time = NULL,
                version = version + 1, update_name = ?
          WHERE id = ? AND version = ?`,
        [operatorName, task.id, task.version]
      );
      await writeStatusLog(conn, {
        taskId: task.id, taskNo: task.task_no, fromStatus: 'CARRIER_ACCEPTED', toStatus: 'DISPATCHED',
        source: logSource, operator: operatorName, remark: `承运商取消接单，退回已派单：${cancelReason}`,
      });
      return { taskNo: task.task_no, status: 'DISPATCHED', message: '取消接单成功，任务已退回已派单' };
    }

    const callbackTransportNo = cutStr(String(b.transportNo ?? '').trim(), 64) || null;
    if (callbackTransportNo && ['PICKUP', 'ARRIVE', 'FINISH'].includes(action) && !task.transport_no) {
      await conn.query('UPDATE shipping_task SET transport_no = ?, update_name = ? WHERE id = ?', [callbackTransportNo, operatorName, task.id]);
      task.transport_no = callbackTransportNo;
    }

    /* ---- 承运商接单并分配司机 ---- */
    if (action === 'ACCEPT') {
      const driverIdParam = b.driverId === undefined || b.driverId === null || b.driverId === '' ? null : Number(b.driverId);
      const externalDriverIdParam = b.externalDriverId ? String(b.externalDriverId).trim() : null;
      const phoneParam = b.phone ? assertPhone(b.phone, { label: '司机手机号 phone', mobileOnly: true }) : null;
      if (!driverIdParam && !externalDriverIdParam && !phoneParam) {
        throw errParam('接单必须提供 driverId、externalDriverId 或司机手机号 phone');
      }
      if (!task.carrier_id) throw errBiz('任务尚未分配承运商，不可接单');

      let drows;
      if (driverIdParam) {
        [drows] = await conn.query('SELECT * FROM driver WHERE id = ? AND deleted = 0', [driverIdParam]);
      } else if (externalDriverIdParam) {
        [drows] = await conn.query(
          'SELECT * FROM driver WHERE external_driver_id = ? AND carrier_id = ? AND deleted = 0',
          [externalDriverIdParam, task.carrier_id]
        );
      } else {
        [drows] = await conn.query(
          'SELECT * FROM driver WHERE phone = ? AND carrier_id = ? AND deleted = 0',
          [phoneParam, task.carrier_id]
        );
      }
      if (drows.length > 1) throw errBiz('一个手机号只能对应一份司机档案，请改用 driverId 指派');
      if (!drows.length && !driverIdParam && b.driverName && phoneParam) {
        const synced = await syncOneDriver(conn, { ...b, phone: phoneParam, carrierId: task.carrier_id });
        [drows] = await conn.query('SELECT * FROM driver WHERE id = ? AND deleted = 0', [synced.driverId]);
      }
      if (!drows.length) {
        throw errNotFound('未找到任务承运商下的司机；新司机建档需提供 driverName、phone、idCard 及驾驶证有效期');
      }

      const driver = drows[0];
      const driverId = Number(driver.id);
      if (Number(driver.status) !== 1) throw errBiz('该司机已停用，不可分派任务');
      if (Number(driver.carrier_id) !== Number(task.carrier_id)) throw errBiz('该司机不属于任务当前承运商，不可接单');

      const planPickupDate = parseDateOnly(b.planPickupDate, '计划提车日期 planPickupDate');
      const estimatedArriveTime = parseDateTime(b.estimatedArriveTime, '预计到达时间 estimatedArriveTime');
      if (task.status === 'DISPATCHED' && !planPickupDate && !task.plan_pickup_date) {
        throw errParam('承运商接单必须提供计划提车日期 planPickupDate');
      }
      const transportNo = cutStr(String(b.transportNo ?? '').trim(), 64) || null;
      const carrierPlateNo = cutStr(String(b.carrierPlateNo ?? b.transportPlateNo ?? b.truckPlateNo ?? '').trim(), 24) || null;
      if (task.status === 'DISPATCHED' && task.task_type === 'VALIDATION' && Number(task.transport_mode) === 2 && !carrierPlateNo && !task.carrier_plate_no) {
        throw errParam('验证车物流托运接单必须提供托运车牌号 carrierPlateNo');
      }
      const acceptedFields = {
        transportNo: transportNo ?? task.transport_no ?? null,
        carrierPlateNo: carrierPlateNo ?? task.carrier_plate_no ?? null,
        planPickupDate: planPickupDate ?? (task.plan_pickup_date ? String(task.plan_pickup_date).slice(0, 10) : null),
        estimatedArriveTime: estimatedArriveTime ?? task.estimated_arrive_time ?? null,
      };

      if (task.status === 'DISPATCHED') {
        await conn.query(
          `UPDATE shipping_task
              SET status = 'CARRIER_ACCEPTED', driver_id = ?, transport_no = COALESCE(?, transport_no),
                  carrier_plate_no = COALESCE(?, carrier_plate_no),
                  plan_pickup_date = COALESCE(?, plan_pickup_date),
                  estimated_arrive_time = COALESCE(?, estimated_arrive_time),
                  version = version + 1, update_name = ?
            WHERE id = ? AND version = ?`,
          [driverId, transportNo, carrierPlateNo, planPickupDate, estimatedArriveTime, operatorName, task.id, task.version]
        );
        await writeStatusLog(conn, {
          taskId: task.id, taskNo: task.task_no, fromStatus: 'DISPATCHED', toStatus: 'CARRIER_ACCEPTED',
          source: logSource, operator: operatorName,
          remark: cutStr(`承运商确认接单，分配司机：${driver.driver_name}${carrierPlateNo ? `，托运车牌：${carrierPlateNo}` : ''}${planPickupDate ? `，计划提车 ${planPickupDate}` : ''}${transportNo ? `，承运单号 ${transportNo}` : ''}`, 255),
        });
        let vdmOutboundId = null;
        if (isVdmTask(task)) {
          const [crows] = await conn.query('SELECT carrier_name, carrier_code FROM carrier WHERE id = ? LIMIT 1', [task.carrier_id]);
          const carrierRow = crows[0] || {};
          vdmOutboundId = await insertVdmOutbound(conn, {
            bizType: VDM_ACCEPT_PUSH,
            taskNo: task.task_no,
            carrierId: task.carrier_id,
            payload: {
              event: 'CARRIER_ACCEPTED',
              taskNo: task.task_no,
              applyNo: task.apply_no || null,
              carrierName: carrierRow.carrier_name || null,
              carrierCode: carrierRow.carrier_code || null,
              transportNo: acceptedFields.transportNo,
              driverName: driver.driver_name || null,
              driverLicenseNo: driver.license_no || null,
              driverPhone: driver.phone || null,
              carrierPlateNo: acceptedFields.carrierPlateNo,
              planPickupDate: acceptedFields.planPickupDate,
              transportMode: task.transport_mode ?? null,
              shipMethod: task.ship_method || null,
            },
          });
        }
        return { taskNo: task.task_no, status: 'CARRIER_ACCEPTED', ...acceptedFields, vdmOutboundId, message: `接单成功，已分配司机：${driver.driver_name}` };
      }
      if (['CARRIER_ACCEPTED', 'PICKED', 'OUTBOUND', 'IN_TRANSIT', 'ARRIVED', 'FINISHED'].includes(task.status)) {
        await conn.query(
          `UPDATE shipping_task
              SET driver_id = COALESCE(driver_id, ?), transport_no = COALESCE(transport_no, ?),
                  carrier_plate_no = COALESCE(carrier_plate_no, ?),
                  plan_pickup_date = COALESCE(plan_pickup_date, ?),
                  estimated_arrive_time = COALESCE(estimated_arrive_time, ?), update_name = ?
            WHERE id = ?`,
          [driverId, transportNo, carrierPlateNo, planPickupDate, estimatedArriveTime, operatorName, task.id]
        );
        await writeStatusLog(conn, {
          taskId: task.id, taskNo: task.task_no, fromStatus: task.status, toStatus: task.status,
          source: logSource, operator: operatorName, remark: `接单状态重复回传，幂等处理仅补记日志（司机：${driver.driver_name}）`,
        });
        return {
          taskNo: task.task_no,
          status: task.status,
          transportNo: task.transport_no ?? transportNo ?? null,
          planPickupDate: task.plan_pickup_date ?? planPickupDate ?? null,
          estimatedArriveTime: task.estimated_arrive_time ?? estimatedArriveTime ?? null,
          message: '接单状态重复回传，幂等处理仅补记日志',
        };
      }
      throw errState(`当前任务状态不允许接单（${task.status}），仅「已派单」可接单`);
    }

    /* ---- 司机确认提车（=发运，回填 ship_time 发运时间；photos 结构化存 status_log.photos） ---- */
    if (action === 'PICKUP') {
      const photos = normalizePhotos(b.photos ?? b.pickupPhotos);
      // 实际提车时间 = 发运时间：选填 YYYY-MM-DD HH:mm:ss（兼容仅日期），允许早于计划提车日期（提前提车），缺省取当前时间
      let shipTime = null;
      if (b.actualPickupDate) {
        const raw = String(b.actualPickupDate).trim().replace('T', ' ');
        if (!/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(raw)) {
          throw errParam('实际提车时间 actualPickupDate 格式不正确，应为 YYYY-MM-DD HH:mm:ss');
        }
        shipTime = raw.length === 10 ? `${raw} 00:00:00` : (raw.length === 16 ? `${raw}:00` : raw);
        if (shipTime > nowStr()) {
          throw errParam(`实际提车时间（${shipTime}）不能晚于当前时间（${nowStr()}）`);
        }
      }
      const photoNote = photos ? `，${photos.length} 张提车照片已同步` : '';

      // 试用车 / 验证车：先记 PICKED，再同事务进入在途，不走 WMS、不建电子签
      if (task.status === 'CARRIER_ACCEPTED' && (task.task_type === 'TRIAL' || task.task_type === 'VALIDATION')) {
        const pickedRes = await applyTrialPickup(conn, {
          task, shipTime, operator: operatorName, source: logSource, photos,
        });
        if (isVdmTask(task)) {
          pickedRes.vdmOutboundId = await insertVdmOutbound(conn, {
            bizType: VDM_STATUS_PUSH,
            taskNo: task.task_no,
            carrierId: task.carrier_id,
            payload: {
              event: 'IN_TRANSIT',
              taskNo: task.task_no,
              applyNo: task.apply_no || null,
              shipTime: shipTime || nowStr(),
              pickupPhotos: photos || [],
            },
          });
        }
        return pickedRes;
      }

      // 手工单：提车后同一事务进入在途，不写出库时间
      if (task.status === 'CARRIER_ACCEPTED' && task.task_source === 'MANUAL') {
        return applyManualPickup(conn, {
          task, shipTime, operator: operatorName, source: logSource, photos,
        });
      }

      // 正常链：承运商已接单 → 已提车（司机先办提车，车辆照片留痕；仓库出库回传后进入在途）
      if (task.status === 'CARRIER_ACCEPTED') {
        await conn.query(
          `UPDATE shipping_task
              SET status = 'PICKED', ship_time = COALESCE(?, NOW()),
                  pickup_photos = COALESCE(?, pickup_photos),
                  version = version + 1, update_name = ?
            WHERE id = ? AND version = ?`,
          [shipTime, photos ? JSON.stringify(photos) : null, operatorName, task.id, task.version]
        );
        await writeStatusLog(conn, {
          taskId: task.id, taskNo: task.task_no, fromStatus: 'CARRIER_ACCEPTED', toStatus: 'PICKED',
          source: logSource, operator: operatorName, photos,
          remark: cutStr(`司机确认提车（发运）${shipTime ? `，发运时间 ${shipTime}（可早于计划提车日期）` : ''}${photoNote}`, 255),
        });
        return { taskNo: task.task_no, status: 'PICKED', message: '提车确认成功，任务状态：已提车，待仓库出库' };
      }

      // 幂等：已提车/已出库/在途/已到达/已完结重复回传，仅补记日志 + 补 ship_time，不回退状态
      if (['PICKED', 'OUTBOUND', 'IN_TRANSIT', 'ARRIVED', 'FINISHED'].includes(task.status)) {
        if (!task.ship_time) {
          await conn.query('UPDATE shipping_task SET ship_time = COALESCE(?, NOW()), update_name = ? WHERE id = ?', [shipTime, operatorName, task.id]);
        }
        await writeStatusLog(conn, {
          taskId: task.id, taskNo: task.task_no, fromStatus: task.status, toStatus: task.status,
          source: logSource, operator: operatorName, photos,
          remark: cutStr(`提车状态重复回传，幂等处理仅补记日志、不回退状态${photoNote ? `；${photos.length} 张提车照片已同步` : ''}`, 255),
        });
        return { taskNo: task.task_no, status: task.status, message: '提车状态重复回传，幂等处理仅补记日志' };
      }
      throw errState(`当前任务状态不允许提车确认（${task.status}），仅「承运商已接单」可确认提车`);
    }

    /* ---- 司机到达（回传运费与实际计算运费分列保存，生成 YF 运费单 FOR UPDATE 幂等） ---- */
    if (action === 'ARRIVE') {
      if (!['IN_TRANSIT', 'ARRIVED', 'FINISHED'].includes(task.status)) {
        throw errState(`当前任务状态不允许到达（${task.status}），车辆尚未出库进入在途`);
      }

      // 司机到达时填写运费信息（PRD 5）：承运商申报运费/申报里程/到达时间选填
      const reportedFreight = assertAmount(b.actualFreight ?? b.carrierReportedFreight ?? b.reportedFreight, { label: '承运商申报运费', required: false });
      const carrierReportedMileage = assertAmount(b.carrierReportedMileage ?? b.reportedMileage ?? b.actualMileage ?? b.mileage, { label: '承运商申报里程', required: false });
      const arriveTime = parseDateTime(b.arriveTime, '到达时间 arriveTime');
      assertNotFuture(arriveTime, '到达时间 arriveTime');
      assertNotBefore(arriveTime, task.ship_time, { label: '到达时间', prevLabel: '提车发运时间' });
      assertNotBefore(arriveTime, task.outbound_date, { label: '到达时间', prevLabel: '出库时间' });
      const arrivePhotos = normalizePhotos(b.photos ?? b.arrivePhotos);
      const arrivePhotoNote = arrivePhotos ? `，${arrivePhotos.length} 张到达照片已同步` : '';

      // 一车一单：任务车辆明细固定 1 台车
      const [vehicleRows] = await conn.query(
        'SELECT id, vin, internal_no, vehicle_owner FROM shipping_task_vehicle WHERE task_id = ? AND deleted = 0',
        [task.id]
      );
      if (vehicleRows.length !== 1) throw errBiz('任务车辆明细异常（一车一单应为 1 台车），请联系管理员核对');
      const vehicle = vehicleRows[0];

      // 兼容旧调用：vehicles 若传，仅允许 1 台且 VIN 须与该任务车辆一致
      let vehicleFreight = null;
      if (b.vehicles !== undefined && b.vehicles !== null) {
        if (!Array.isArray(b.vehicles) || b.vehicles.length !== 1) {
          throw errParam('一车一单：车辆运费 vehicles 仅允许 1 台车');
        }
        const vin = String(b.vehicles[0]?.vin ?? '').trim().toUpperCase();
        if (!vin) throw errParam('车辆 VIN 必填');
        if (vin !== String(vehicle.vin).toUpperCase()) throw errBiz(`VIN ${vin} 不属于该任务`);
        vehicleFreight = assertAmount(b.vehicles[0]?.actualFreight, { label: '车辆实际运费 actualFreight' });
      }
      if (vehicleFreight !== null && reportedFreight !== null && Math.abs(vehicleFreight - reportedFreight) > 0.005) {
        throw errBiz(`车辆运费 ${vehicleFreight} 与任务实际运费 ${reportedFreight} 不一致`);
      }
      const carrierReportedFreight = vehicleFreight ?? reportedFreight ?? null;
      const actuals = await buildArrivalActuals(task, {
        longitude: b.longitude ?? b.arriveLongitude ?? b.actualEndLongitude,
        latitude: b.latitude ?? b.arriveLatitude ?? b.actualEndLatitude,
        locationDesc: b.locationDesc ?? b.arriveLocationDesc,
        exceptionFee: b.exceptionFee,
        exceptionDesc: b.exceptionDesc,
      }, true);
      const finalMileage = actuals.actualMileage;
      const actualCalc = await calcActualFreight(task.carrier_id, finalMileage, conn);
      const actualCalcFreight = actualCalc?.plan_freight ?? null;
      const finalFreight = actualCalcFreight ?? carrierReportedFreight ?? (task.plan_freight != null ? Number(task.plan_freight) : null) ?? (task.crm_plan_freight != null ? Number(task.crm_plan_freight) : 0);
      const upstreamPlanFreight = task.task_source === 'MANUAL' ? null : (task.crm_plan_freight ?? null);
      const stpPlanFreight = task.plan_freight ?? null;

      let freightNo = null;
      let billCreated = false;
      let vdmOutboundId = null;
      if (task.status !== 'ARRIVED' && task.status !== 'FINISHED') {
        const storedArrive = arriveTime || nowStr();
        const delay = delayMinutes(storedArrive, task.predicted_arrive_time);
        await conn.query(
          `UPDATE shipping_task SET status = 'ARRIVED', arrive_time = ?,
                  arrive_photos = COALESCE(?, arrive_photos),
                  carrier_reported_freight = ?, carrier_reported_mileage = ?, actual_calc_freight = ?,
                  actual_mileage = ?, actual_start_address = ?, actual_start_longitude = ?, actual_start_latitude = ?,
                  actual_end_address = ?, actual_end_longitude = ?, actual_end_latitude = ?,
                  exception_fee = ?, exception_desc = ?, delay_minutes = ?, remaining_minutes = NULL,
                  version = version + 1, update_name = ?
            WHERE id = ? AND version = ?`,
          [
            storedArrive, arrivePhotos ? JSON.stringify(arrivePhotos) : null,
            carrierReportedFreight, carrierReportedMileage, actualCalcFreight, actuals.actualMileage,
            actuals.actualStartAddress, actuals.actualStartLongitude, actuals.actualStartLatitude,
            actuals.actualEndAddress, actuals.actualEndLongitude, actuals.actualEndLatitude,
            actuals.exceptionFee, actuals.exceptionDesc, delay, operatorName, task.id, task.version,
          ]
        );
        const [insertedTrack] = await conn.query(
          `INSERT INTO transport_track
            (task_id, task_no, transport_no, longitude, latitude, location_desc, speed, report_time, create_name, update_name)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
          [
            task.id, task.task_no, task.transport_no, actuals.actualEndLongitude, actuals.actualEndLatitude,
            actuals.actualEndAddress, storedArrive, operatorName, operatorName,
          ]
        );
        newArrivalTrackId = insertedTrack.insertId;
        await writeStatusLog(conn, {
          taskId: task.id, taskNo: task.task_no, fromStatus: task.status, toStatus: 'ARRIVED',
          source: logSource, operator: operatorName,
          photos: arrivePhotos,
          remark: cutStr(`司机确认到达${carrierReportedFreight !== null ? `，实际运费 ${carrierReportedFreight}` : ''}${Number(actuals.exceptionFee) > 0 ? `，异常费用 ${actuals.exceptionFee}` : ''}${finalMileage !== null ? `，实际里程 ${finalMileage} km` : ''}${arriveTime ? `，到达时间 ${arriveTime}` : ''}${arrivePhotoNote}`, 255),
        });
        if (isVdmTask(task)) {
          vdmOutboundId = await insertVdmOutbound(conn, {
            bizType: VDM_ARRIVE_PUSH,
            taskNo: task.task_no,
            carrierId: task.carrier_id,
            payload: {
              event: 'ARRIVED',
              notify: true,
              taskNo: task.task_no,
              applyNo: task.apply_no || null,
              vin: vehicle.vin,
              internalNo: vehicle.internal_no || null,
              arriveTime: storedArrive,
              actualEndAddress: actuals.actualEndAddress || null,
              actualEndLongitude: actuals.actualEndLongitude ?? null,
              actualEndLatitude: actuals.actualEndLatitude ?? null,
              actualMileage: finalMileage ?? null,
              arrivePhotos: arrivePhotos || [],
              applicantName: task.applicant_name || null,
              applicantId: task.applicant_id || null,
              vehicleOwner: vehicle.vehicle_owner || null,
              receiverName: task.receiver_name || null,
              receiverPhone: task.receiver_phone || null,
            },
          });
        }
      } else {
        await writeStatusLog(conn, {
          taskId: task.id, taskNo: task.task_no, fromStatus: task.status, toStatus: task.status,
          source: logSource, operator: operatorName, photos: arrivePhotos,
          remark: cutStr(`到达状态重复回传，幂等处理仅补记日志${arrivePhotoNote ? `；${arrivePhotos.length} 张到达照片已同步` : ''}`, 255),
        });
      }

      // 生成运费结算单（FOR UPDATE 幂等：已存在则不重复生成）；里程继承任务主表
      const [bills] = await conn.query('SELECT * FROM freight_bill WHERE task_id = ? AND deleted = 0 FOR UPDATE', [task.id]);
      if (bills.length) {
        freightNo = bills[0].freight_no;
      } else {
        freightNo = await nextSeq('YF', conn); // 运费单号 YF+yyyyMMdd+4 位
        await conn.query(
          `INSERT INTO freight_bill
            (freight_no, task_id, task_no, carrier_id, driver_id, start_location, end_location, mileage, stp_plan_mileage,
             actual_mileage, carrier_reported_mileage, actual_start_address, actual_end_address,
             upstream_plan_freight, stp_plan_freight, plan_freight, carrier_reported_freight, actual_calc_freight, pending_freight, actual_freight,
             exception_fee, exception_desc, reconcile_status, create_name, update_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          [freightNo, task.id, task.task_no, task.carrier_id, task.driver_id,
           task.pickup_address || task.ship_location, task.delivery_address || task.delivery_area,
           task.mileage, task.route_mileage, actuals.actualMileage, carrierReportedMileage, actuals.actualStartAddress, actuals.actualEndAddress,
           upstreamPlanFreight, stpPlanFreight, task.plan_freight, carrierReportedFreight, actualCalcFreight, carrierReportedFreight, null,
           actuals.exceptionFee, actuals.exceptionDesc, operatorName, operatorName]
        );
        billCreated = true;
      }
      return {
        taskNo: task.task_no, status: task.status === 'ARRIVED' || task.status === 'FINISHED' ? task.status : 'ARRIVED',
        freightNo, billCreated, actualFreight: finalFreight,
        mileage: task.mileage, actualMileage: finalMileage,
        exceptionFee: actuals.exceptionFee,
        vdmOutboundId,
        message: `到达确认成功${billCreated ? `，已生成运费结算单 ${freightNo}（待对账）` : `，运费单 ${freightNo} 已存在（幂等）`}`,
      };
    }

    /* ---- 司机完结（同步运费单 finish_time） ---- */
    if (action === 'FINISH') {
      if (task.arrive_time && String(task.arrive_time) > nowStr()) {
        throw errBiz(`当前时间（${nowStr()}）早于到达时间（${task.arrive_time}），须到达时间之后才能完结`);
      }
      const finishPhotos = normalizePhotos(b.photos ?? b.finishPhotos);
      const finishPhotoNote = finishPhotos ? `，${finishPhotos.length} 张交接照片已同步` : '';
      if (task.status === 'ARRIVED') {
        await conn.query(
          `UPDATE shipping_task SET status = 'FINISHED', finish_time = NOW(), remaining_minutes = NULL,
                  version = version + 1, update_name = ?
            WHERE id = ? AND version = ?`,
          [operatorName, task.id, task.version]
        );
        await conn.query('UPDATE freight_bill SET finish_time = NOW(), update_name = ? WHERE task_id = ? AND deleted = 0', [operatorName, task.id]);
        await writeStatusLog(conn, {
          taskId: task.id, taskNo: task.task_no, fromStatus: 'ARRIVED', toStatus: 'FINISHED',
          source: logSource, operator: operatorName, photos: finishPhotos,
          remark: cutStr(`司机与客户完成交接，运单完结，已同步运费单完结时间${finishPhotoNote}`, 255),
        });
        let vdmOutboundId = null;
        if (isVdmTask(task)) {
          vdmOutboundId = await insertVdmOutbound(conn, {
            bizType: VDM_STATUS_PUSH,
            taskNo: task.task_no,
            carrierId: task.carrier_id,
            payload: {
              event: 'FINISHED',
              taskNo: task.task_no,
              applyNo: task.apply_no || null,
              finishTime: nowStr(),
            },
          });
        }
        return { taskNo: task.task_no, status: 'FINISHED', vdmOutboundId, message: '任务已完结，运费单完结时间已同步' };
      }
      if (task.status === 'FINISHED') {
        await writeStatusLog(conn, {
          taskId: task.id, taskNo: task.task_no, fromStatus: 'FINISHED', toStatus: 'FINISHED',
          source: logSource, operator: operatorName, photos: finishPhotos,
          remark: cutStr(`完结状态重复回传，幂等处理仅补记日志${finishPhotoNote ? `；${finishPhotos.length} 张交接照片已同步` : ''}`, 255),
        });
        return { taskNo: task.task_no, status: 'FINISHED', message: '完结状态重复回传，幂等处理仅补记日志' };
      }
      throw errState(`当前任务状态不允许完结（${task.status}），仅「已到达」可完结`);
    }
  });

  if (newArrivalTrackId) {
    try {
      await planTrackRoute(newArrivalTrackId);
    } catch (error) {
      console.error(`[轨迹路线] 到达上报点 ${newArrivalTrackId} 规划失败：${error.message}`);
    }
  }
  if (result?.esignOutboundId) {
    try {
      await pushEsignCreate(result.esignOutboundId);
    } catch (error) {
      console.error(`[电子签外呼] ${result.taskNo} 失败：${error.message}`);
    }
  }
  if (result?.vdmOutboundId) {
    try {
      await dispatchVdmOutbound(result.vdmOutboundId);
    } catch (error) {
      console.error(`[VDM回调] ${result.taskNo} 失败：${error.message}`);
    }
  }
  if (result?.refreshRemaining && result.taskId) scheduleRemainingRefresh(result.taskId);
  return result;
}

/* 按状态拆分的四个回传接口（共用状态机、幂等与时间校验） */
router.post(['/shipping-tasks/accept', '/sq/shipping-tasks/accept'], wrap(async (req, res) => {
  const result = await runStatusAction(req, 'ACCEPT');
  ok(res, result, result.message);
}));


router.post(['/shipping-tasks/cancel-accept', '/sq/shipping-tasks/cancel-accept'], wrap(async (req, res) => {
  const result = await runStatusAction(req, 'CANCEL_ACCEPT');
  ok(res, result, result.message);
}));


router.post(['/shipping-tasks/pickup', '/sq/shipping-tasks/pickup'], wrap(async (req, res) => {
  const result = await runStatusAction(req, 'PICKUP');
  ok(res, result, result.message);
}));


router.post(['/shipping-tasks/arrive', '/sq/shipping-tasks/arrive'], wrap(async (req, res) => {
  const result = await runStatusAction(req, 'ARRIVE');
  ok(res, result, result.message);
}));


router.post(['/shipping-tasks/finish', '/sq/shipping-tasks/finish'], wrap(async (req, res) => {
  const result = await runStatusAction(req, 'FINISH');
  ok(res, result, result.message);
}));


/**
 * 提车/到达照片按节点全量覆盖更新（支持所有任务类型；不向运输日志轴追加节点，历史记录由入站日志和原始节点留存）。
 * POST /api/external/shipping-tasks/photos/update (同时挂 /sq/shipping-tasks/photos/update)
 * 入参：taskNo/applyNo/orderNo, stage ('PICKUP' | 'ARRIVE'), photos (string[])
 */
router.post(['/shipping-tasks/photos/update', '/sq/shipping-tasks/photos/update'], wrap(async (req, res) => {
  const b = req.body || {};
  const stage = String(b.stage ?? b.photoStage ?? '').trim().toUpperCase();
  if (!['PICKUP', 'ARRIVE'].includes(stage)) {
    throw errParam('照片节点 stage 仅支持 PICKUP(提车照片) 或 ARRIVE(到达照片)');
  }
  const photos = normalizePhotos(b.photos);
  if (!photos || !photos.length) {
    throw errParam('请提供至少 1 张合法的 http/https 照片链接 photos');
  }
  const operatorName = cutStr(String(b.operator ?? '').trim(), 64) || '狮桥物流';

  const result = await withTransaction(async (conn) => {
    const task = await lockTaskByRef(conn, { orderNo: b.orderNo, applyNo: b.applyNo, taskNo: b.taskNo });
    if (['FINISHED', 'CANCELLED', 'ABNORMAL_END'].includes(task.status)) {
      throw errState(`当前任务状态为「${task.status}」，已完结、已取消或已异常结束的任务不允许更新照片`);
    }
    if (stage === 'PICKUP' && !['PICKED', 'OUTBOUND', 'IN_TRANSIT', 'ARRIVED'].includes(task.status)) {
      throw errState(`当前任务尚未提车（${task.status}），不可更新提车照片`);
    }
    if (stage === 'ARRIVE' && task.status !== 'ARRIVED') {
      throw errState(`当前任务尚未到达（${task.status}），不可更新到达照片`);
    }

    const col = stage === 'PICKUP' ? 'pickup_photos' : 'arrive_photos';
    const photosJson = JSON.stringify(photos);
    await conn.query(
      `UPDATE shipping_task
          SET ${col} = ?, version = version + 1, update_name = ?
        WHERE id = ? AND version = ?`,
      [photosJson, operatorName, task.id, task.version],
    );
    // 同步覆盖日志轴中对应节点（PICKED / ARRIVED）的照片，不追加新日志节点
    const targetStatus = stage === 'PICKUP' ? 'PICKED' : 'ARRIVED';
    await conn.query(
      `UPDATE task_status_log
          SET photos = ?, update_name = ?
        WHERE id = (
          SELECT id FROM (
            SELECT id FROM task_status_log
             WHERE task_id = ? AND to_status = ?
             ORDER BY id DESC LIMIT 1
          ) AS latest_log
        )`,
      [photosJson, operatorName, task.id, targetStatus],
    );

    let vdmOutboundId = null;
    if (isVdmTask(task)) {
      vdmOutboundId = await insertVdmOutbound(conn, {
        bizType: VDM_PHOTOS_PUSH,
        taskNo: task.task_no,
        carrierId: task.carrier_id,
        payload: {
          event: 'PHOTOS_UPDATED',
          stage,
          taskNo: task.task_no,
          applyNo: task.apply_no || null,
          photos,
          updatedAt: nowStr(),
        },
      });
    }

    return {
      taskNo: task.task_no,
      stage,
      photos,
      count: photos.length,
      vdmOutboundId,
      message: `${stage === 'PICKUP' ? '提车' : '到达'}照片已全量更新（共 ${photos.length} 张）`,
    };
  });

  if (result?.vdmOutboundId) {
    try {
      await dispatchVdmOutbound(result.vdmOutboundId);
    } catch (error) {
      console.error(`[VDM照片同步] ${result.taskNo} 失败：${error.message}`);
    }
  }
  ok(res, result, result.message);
}));

/**
 * 狮桥/司机端异常结束上报（路径 1 闭环 & 路径 2 手机端直通）。
 * POST /api/external/shipping-tasks/abnormal-end（同时挂 /sq/shipping-tasks/abnormal-end）
 * 允许状态：IN_TRANSIT / TERMINATING（ABNORMAL_END 幂等）
 * 入参：taskNo/applyNo/orderNo, actualFreight(必填, >=0), reason(路径2必填), feeDesc, endTime, longitude, latitude, locationDesc, photos
 * 结果：转终态 ABNORMAL_END、停拉轨迹、生成待对账运费单 YF、VDM 任务自动回传通知对应人。
 */
router.post(['/shipping-tasks/abnormal-end', '/sq/shipping-tasks/abnormal-end'], wrap(async (req, res) => {
  const b = req.body || {};
  const reportedFreight = assertAmount(b.actualFreight ?? b.abnormalFreight ?? b.carrierReportedFreight, { label: '承运商申报运费', required: true });
  const carrierReportedMileage = assertAmount(b.carrierReportedMileage ?? b.reportedMileage ?? b.actualMileage ?? b.mileage, { label: '承运商申报里程', required: false });
  const endTime = parseDateTime(b.endTime ?? b.abnormalEndTime, '异常结束时间 endTime');
  assertNotFuture(endTime, '异常结束时间 endTime');
  const photos = normalizePhotos(b.photos ?? b.abnormalEndPhotos);
  const inputReason = cutStr(String(b.reason ?? b.abnormalEndReason ?? '').trim(), 500);
  const feeDesc = cutStr(String(b.feeDesc ?? b.exceptionDesc ?? '').trim(), 500);
  const operatorName = cutStr(String(b.operator ?? '').trim(), 64) || '狮桥物流';
  const logSource = String(req.path || '').includes('/sq/') ? 'SQ' : 'SQ';

  let newEndTrackId = null;
  const result = await withTransaction(async (conn) => {
    const task = await lockTaskByRef(conn, { orderNo: b.orderNo, applyNo: b.applyNo, taskNo: b.taskNo });
    if (!['IN_TRANSIT', 'TERMINATING', 'ABNORMAL_END'].includes(task.status)) {
      throw errState(`当前任务状态为「${task.status}」，仅在途或终止确认中任务可上报异常结束`);
    }
    assertNotBefore(endTime, task.ship_time, { label: '异常结束时间', prevLabel: '提车发运时间' });

    const finalReason = inputReason || task.abnormal_end_reason || '';
    if (!finalReason) throw errParam('请填写异常结束原因 reason');

    const [vehicleRows] = await conn.query(
      'SELECT id, vin, internal_no, vehicle_owner FROM shipping_task_vehicle WHERE task_id = ? AND deleted = 0 ORDER BY id LIMIT 1',
      [task.id],
    );
    const vehicle = vehicleRows[0] || {};

    if (task.status === 'ABNORMAL_END') {
      const [bills] = await conn.query('SELECT freight_no FROM freight_bill WHERE task_id = ? AND deleted = 0 LIMIT 1', [task.id]);
      return {
        taskNo: task.task_no,
        status: 'ABNORMAL_END',
        freightNo: bills[0]?.freight_no ?? null,
        billCreated: false,
        actualFreight: reportedFreight,
        idempotent: true,
        message: '异常结束重复回传，幂等返回',
      };
    }

    const storedEndTime = endTime || nowStr();
    const combinedDesc = cutStr(`[异常结束] ${finalReason}${feeDesc ? `；费用说明：${feeDesc}` : ''}`, 500);
    const actuals = await buildArrivalActuals(task, {
      longitude: b.longitude ?? b.endLongitude,
      latitude: b.latitude ?? b.endLatitude,
      locationDesc: b.locationDesc ?? b.endLocationDesc,
      exceptionFee: 0,
      exceptionDesc: combinedDesc,
    }, true);
    const actualCalc = await calcActualFreight(task.carrier_id, actuals.actualMileage, conn);
    const actualCalcFreight = actualCalc?.plan_freight ?? null;
    const upstreamPlanFreight = task.task_source === 'MANUAL' ? null : (task.crm_plan_freight ?? null);
    const stpPlanFreight = task.plan_freight ?? null;

    await conn.query(
      `UPDATE shipping_task
          SET status = 'ABNORMAL_END',
              abnormal_end_reason = ?,
              abnormal_end_time = ?,
              abnormal_end_photos = COALESCE(?, abnormal_end_photos),
              carrier_reported_freight = ?,
              carrier_reported_mileage = ?,
              actual_calc_freight = ?,
              actual_mileage = ?,
              actual_start_address = ?,
              actual_start_longitude = ?,
              actual_start_latitude = ?,
              actual_end_address = ?,
              actual_end_longitude = ?,
              actual_end_latitude = ?,
              exception_desc = ?,
              remaining_minutes = NULL,
              delay_minutes = NULL,
              version = version + 1,
              update_name = ?
        WHERE id = ? AND version = ?`,
      [
        finalReason,
        storedEndTime,
        photos ? JSON.stringify(photos) : null,
        reportedFreight,
        carrierReportedMileage,
        actualCalcFreight,
        actuals.actualMileage,
        actuals.actualStartAddress,
        actuals.actualStartLongitude,
        actuals.actualStartLatitude,
        actuals.actualEndAddress,
        actuals.actualEndLongitude,
        actuals.actualEndLatitude,
        combinedDesc,
        operatorName,
        task.id,
        task.version,
      ],
    );

    if (actuals.actualEndLongitude != null && actuals.actualEndLatitude != null) {
      const [insertedTrack] = await conn.query(
        `INSERT INTO transport_track
          (task_id, task_no, transport_no, longitude, latitude, location_desc, speed, report_time, create_name, update_name)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        [
          task.id, task.task_no, task.transport_no,
          actuals.actualEndLongitude, actuals.actualEndLatitude, actuals.actualEndAddress,
          storedEndTime, operatorName, operatorName,
        ],
      );
      newEndTrackId = insertedTrack.insertId;
    }

    await writeStatusLog(conn, {
      taskId: task.id,
      taskNo: task.task_no,
      fromStatus: task.status,
      toStatus: 'ABNORMAL_END',
      source: logSource,
      operator: operatorName,
      photos,
      remark: cutStr(`任务异常结束，上报运费 ¥${reportedFreight.toFixed(2)}${actuals.actualMileage != null ? `，实际里程 ${actuals.actualMileage} km` : ''}；原因：${finalReason}${feeDesc ? `（${feeDesc}）` : ''}`, 255),
    });

    // 生成待对账运费单（FOR UPDATE 幂等）
    let freightNo = null;
    let billCreated = false;
    const [bills] = await conn.query('SELECT * FROM freight_bill WHERE task_id = ? AND deleted = 0 FOR UPDATE', [task.id]);
    if (bills.length) {
      freightNo = bills[0].freight_no;
    } else {
      freightNo = await nextSeq('YF', conn);
      await conn.query(
        `INSERT INTO freight_bill
          (freight_no, task_id, task_no, carrier_id, driver_id, start_location, end_location, mileage, stp_plan_mileage,
           actual_mileage, carrier_reported_mileage, actual_start_address, actual_end_address,
           upstream_plan_freight, stp_plan_freight, plan_freight, carrier_reported_freight, actual_calc_freight, pending_freight, actual_freight,
           exception_fee, exception_desc, reconcile_status, create_name, update_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?)`,
        [
          freightNo, task.id, task.task_no, task.carrier_id, task.driver_id,
          task.pickup_address || task.ship_location, actuals.actualEndAddress || task.delivery_address || task.delivery_area,
          task.mileage, task.route_mileage, actuals.actualMileage, carrierReportedMileage, actuals.actualStartAddress, actuals.actualEndAddress,
          upstreamPlanFreight, stpPlanFreight, task.plan_freight, reportedFreight, actualCalcFreight, reportedFreight, null,
          combinedDesc, operatorName, operatorName,
        ],
      );
      billCreated = true;
    }

    let vdmOutboundId = null;
    if (isVdmTask(task)) {
      vdmOutboundId = await insertVdmOutbound(conn, {
        bizType: VDM_ABNORMAL_END_PUSH,
        taskNo: task.task_no,
        carrierId: task.carrier_id,
        payload: {
          event: 'ABNORMAL_END',
          notify: true,
          taskNo: task.task_no,
          applyNo: task.apply_no || null,
          vin: vehicle.vin || null,
          internalNo: vehicle.internal_no || null,
          abnormalEndTime: storedEndTime,
          abnormalEndReason: finalReason,
          feeDesc: feeDesc || null,
          actualFreight: reportedFreight,
          actualMileage: actuals.actualMileage ?? null,
          actualEndAddress: actuals.actualEndAddress || null,
          photos: photos || [],
          applicantName: task.applicant_name || null,
          applicantId: task.applicant_id || null,
          vehicleOwner: vehicle.vehicle_owner || null,
          receiverName: task.receiver_name || null,
          receiverPhone: task.receiver_phone || null,
        },
      });
    }

    return {
      taskNo: task.task_no,
      status: 'ABNORMAL_END',
      freightNo,
      billCreated,
      actualFreight: reportedFreight,
      actualMileage: actuals.actualMileage,
      vdmOutboundId,
      message: `异常结束确认成功${billCreated ? `，已生成待对账运费单 ${freightNo}` : `，运费单 ${freightNo} 已存在`}`,
    };
  });

  if (newEndTrackId) {
    try {
      await planTrackRoute(newEndTrackId);
    } catch (error) {
      console.error(`[轨迹路线] 异常结束点 ${newEndTrackId} 规划失败：${error.message}`);
    }
  }
  if (result?.vdmOutboundId) {
    try {
      await dispatchVdmOutbound(result.vdmOutboundId);
    } catch (error) {
      console.error(`[VDM异常结束通知] ${result.taskNo} 失败：${error.message}`);
    }
  }
  ok(res, result, result.message);
}));

function normalizeSignStatus(status, hasCustomer) {
  const raw = String(status || '').trim();
  if (raw === '深向-物流:完成签署') return '深向-物流:已完成签署';
  if (raw === '已签署') return '已完成签署';
  if (raw === '已废弃' || raw === '已过期') return '已过期/已废弃';
  if (!raw || raw === '未签署') {
    return hasCustomer ? '深向-物流-客户:待物流签署' : '深向-物流:待物流签署';
  }
  if (raw === '已完成签署' && hasCustomer === false) return '深向-物流:已完成签署';
  return raw;
}

function isCustomerEsign(row) {
  return String(row.sign_status || '').startsWith('深向-物流-客户')
    || Boolean(row.party_customer)
    || String(row.sign_party || '').includes('客户')
    || String(row.sign_type || '').includes('客户');
}

function canReplaceByResync(status, customerPhase) {
  if (customerPhase) {
    return status === '深向-物流-客户:待物流签署' || status === '深向-物流-客户:待客户签署';
  }
  return status === '深向-物流:待物流签署';
}

function isTerminalSigned(status) {
  return status === '深向-物流:已完成签署' || status === '已完成签署';
}

function statusPath(status, hasCustomer) {
  const current = normalizeSignStatus(status, hasCustomer);
  if (current === '深向-物流:待物流签署') return ['深向-物流:待物流签署'];
  if (current === '深向-物流:已完成签署') {
    return ['深向-物流:待物流签署', '深向-物流:已完成签署'];
  }
  if (current === '深向-物流-客户:待物流签署') {
    return ['深向-物流-客户:待物流签署'];
  }
  if (current === '深向-物流-客户:待客户签署') {
    return ['深向-物流-客户:待物流签署', '深向-物流-客户:待客户签署'];
  }
  if (current === '已完成签署') {
    return ['深向-物流-客户:待物流签署', '深向-物流-客户:待客户签署', '已完成签署'];
  }
  if (current === '已过期/已废弃') return ['已过期/已废弃'];
  return [current];
}

async function appendEsignFlow(conn, row) {
  await conn.query(
    `INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
     VALUES (?, ?, ?, ?, ?)`,
    [row.vin, row.esignId, row.recordId || null, row.status, row.eventTime || nowStr()]
  );
}

/** 状态一次跳到后面时，把还没记过的前序步骤补上。每一步都写下这次 CRM 同步时间。 */
async function appendReachedStatus(conn, row) {
  const [haveRows] = await conn.query(
    'SELECT sign_status FROM esign_flow WHERE esign_id = ? AND vin = ?',
    [row.esignId, row.vin]
  );
  const have = new Set(haveRows.map((item) => item.sign_status));
  const syncedAt = row.eventTime || row.startedAt || nowStr();
  const allowed = new Set(
    row.hasCustomer
      ? ['深向-物流-客户:待物流签署', '深向-物流-客户:待客户签署', '已完成签署', '已过期/已废弃']
      : ['深向-物流:待物流签署', '深向-物流:已完成签署', '已过期/已废弃'],
  );
  for (const step of statusPath(row.status, row.hasCustomer)) {
    if (have.has(step) || !allowed.has(step)) continue;
    await appendEsignFlow(conn, {
      vin: row.vin,
      esignId: row.esignId,
      recordId: row.recordId,
      status: step,
      eventTime: syncedAt,
    });
  }
}

/* 物流、客户各记各的完成时间。未完成的那一步清空，已完成的一步保留原时间。 */
function stepSignTimes(row, status, explicit) {
  const hasCustomer = Boolean(row.party_customer);
  let logistics = row.logistics_sign_time || null;
  let customer = hasCustomer ? (row.customer_sign_time || null) : null;
  const current = normalizeSignStatus(status, hasCustomer);
  const logisticsDone = current === '深向-物流:已完成签署'
    || current === '深向-物流-客户:待客户签署'
    || (current === '已完成签署' && !hasCustomer);
  const logisticsPending = current === '深向-物流:待物流签署'
    || current === '深向-物流-客户:待物流签署';
  const customerDone = current === '已完成签署' && hasCustomer;

  if (explicit.logistics) logistics = explicit.logistics;
  else if (logisticsPending) logistics = null;
  else if (logisticsDone && !logistics) logistics = explicit.now;

  if (!hasCustomer) customer = null;
  else if (explicit.customer) customer = explicit.customer;
  else if (customerDone && !customer) customer = explicit.now;
  else if (!customerDone) customer = null;

  return { logistics, customer, latest: customer || logistics || null };
}

/* ======================= ⑭ CRM：电子签签署状态同步 ======================= */
// POST /api/external/esign/sign-status  （物流签署时间和客户签署时间分开回填，不共用一个完成时间）
router.post(['/esign/sign-status', '/crm/esign/sign-status'], wrap(async (req, res) => {
  const b = req.body || {};
  const esignId = String(b.esignId ?? '').trim();
  const rawStatus = cutStr(String(b.signStatus ?? b.sign_status ?? '').trim(), 64);
  if (!esignId) throw errParam('电子签 ID esignId 必填');
  if (!rawStatus) throw errParam('签署状态 signStatus 必填（CRM 原文状态）');
  if (rawStatus.startsWith('深向-客户')) throw errParam('不支持深向-客户签署状态');
  const ALLOWED_SIGN_STATUS = new Set([
    '深向-物流:待物流签署',
    '深向-物流:已完成签署',
    '深向-物流-客户:待客户签署',
    '深向-物流-客户:待物流签署',
    '已完成签署',
    '已过期/已废弃',
  ]);
  const explicit = {
    logistics: b.logisticsSignTime || b.logistics_sign_time
      ? parseDateTime(b.logisticsSignTime || b.logistics_sign_time, '物流签署时间')
      : null,
    customer: b.customerSignTime || b.customer_sign_time
      ? parseDateTime(b.customerSignTime || b.customer_sign_time, '客户签署时间')
      : null,
    now: nowStr(),
  };

  const result = await withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM esign_record WHERE esign_id = ? AND deleted = 0 ORDER BY id FOR UPDATE', [esignId]);
    if (!rows.length) throw errNotFound(`电子签 ${esignId} 不存在`);

    const live = rows.filter((r) => r.sign_status !== '已过期/已废弃');
    if (!live.length) {
      return { esignId, signStatus: '已过期/已废弃', logisticsSignTime: null, customerSignTime: null, idempotent: true };
    }

    const signStatus = normalizeSignStatus(rawStatus, isCustomerEsign(live[0]));
    if (!ALLOWED_SIGN_STATUS.has(signStatus)) throw errParam(`签署状态不支持：${signStatus}`);
    if (live.every((r) => isTerminalSigned(r.sign_status)) && signStatus !== live[0].sign_status) {
      const sample = live[0];
      return {
        esignId,
        signStatus: sample.sign_status,
        logisticsSignTime: sample.logistics_sign_time || null,
        customerSignTime: sample.customer_sign_time || null,
        idempotent: true,
      };
    }

    if (live.every((r) => r.sign_status === signStatus) && !explicit.logistics && !explicit.customer) {
      const sample = rows[0];
      return {
        esignId,
        signStatus,
        logisticsSignTime: sample.logistics_sign_time || null,
        customerSignTime: sample.customer_sign_time || null,
        idempotent: true,
      };
    }

    let logisticsSignTime = null;
    let customerSignTime = null;
    for (const row of live) {
      const times = stepSignTimes(row, signStatus, explicit);
      await conn.query(
        `UPDATE esign_record
            SET sign_status = ?, logistics_sign_time = ?, customer_sign_time = ?, sign_time = ?, update_name = 'CRM 系统'
          WHERE id = ?`,
        [signStatus, times.logistics, times.customer, times.latest, row.id]
      );
      logisticsSignTime = times.logistics;
      customerSignTime = times.customer;
      if (row.sign_status !== signStatus) {
        await appendReachedStatus(conn, {
          vin: row.vin,
          esignId,
          recordId: row.id,
          status: signStatus,
          hasCustomer: Boolean(row.party_customer),
          eventTime: explicit.now,
          startedAt: row.initiate_time || explicit.now,
        });
      }
    }
    return { esignId, signStatus, logisticsSignTime, customerSignTime, idempotent: false };
  });

  ok(res, {
    esignId: result.esignId,
    signStatus: result.signStatus,
    logisticsSignTime: result.logisticsSignTime,
    customerSignTime: result.customerSignTime,
  }, result.idempotent
    ? '签署状态与当前一致，幂等处理直接返回'
    : `签署状态已更新：${result.signStatus}`);
}));

/* ======================= 辅助：统一定位 + 行锁 ======================= */
/** 统一定位并锁定任务（FOR UPDATE）：orderNo 优先，其次 taskNo，兼容 applyNo（须唯一对应单任务） */
async function lockTaskByRef(conn, { orderNo, applyNo, taskNo }) {
  const order = String(orderNo ?? '').trim();
  const apply = String(applyNo ?? '').trim();
  const no = String(taskNo ?? '').trim();
  if (!order && !no && !apply) throw errParam('请提供订单号 orderNo（推荐）、任务单号 taskNo 或发运申请号 applyNo');
  let rows;
  if (order) {
    [rows] = await conn.query('SELECT * FROM shipping_task WHERE order_no = ? AND deleted = 0 FOR UPDATE', [order]);
    if (!rows.length) throw errNotFound(`订单号 ${order} 对应的任务不存在`);
    return rows[0];
  }
  if (no) {
    [rows] = await conn.query('SELECT * FROM shipping_task WHERE task_no = ? AND deleted = 0 FOR UPDATE', [no]);
    if (!rows.length) throw errNotFound(`任务单号 ${no} 对应的任务不存在`);
    return rows[0];
  }
  [rows] = await conn.query('SELECT * FROM shipping_task WHERE apply_no = ? AND deleted = 0 ORDER BY id FOR UPDATE', [apply]);
  if (!rows.length) throw errNotFound(`发运申请号 ${apply} 对应的任务不存在`);
  if (rows.length > 1) throw errParam(`发运申请号 ${apply} 对应 ${rows.length} 条任务，请改用订单号 orderNo 定位具体车辆`);
  return rows[0];
}

module.exports = router;
