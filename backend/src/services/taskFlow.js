/**
 * 门户任务流转服务：承运商接单指派、司机提车/到达/结单
 * 与 external.js 的状态机保持一致：
 *   DISPATCHED → CARRIER_ACCEPTED → PICKED → (WMS) OUTBOUND → IN_TRANSIT → ARRIVED → FINISHED
 * 所有写操作带乐观锁 version，重复提交返回状态错误；附件统一落 task_file
 */
const { query, withTransaction, nextSeq } = require('../db');
const {
  errParam, errBiz, errState, errNotFound,
  localDateStr, assertAmount, cutStr,
} = require('../helpers');
const { notify } = require('./notify');
const { delayMinutes, scheduleRemainingRefresh } = require('./taskEstimate');
const { buildArrivalActuals } = require('./taskActuals');
const { calcActualFreight } = require('../freightCalc');
const { applyManualPickup } = require('./manualTaskPickup');
const { pushEsignCreate } = require('./esignCreate');

const PICKUP_PHOTO_MIN = Number(process.env.PICKUP_PHOTO_MIN) || 4;

function pad(n) { return n < 10 ? `0${n}` : String(n); }

function localDateTime(d = new Date()) {
  return `${localDateStr(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function normalizePhotos(photos) {
  if (!Array.isArray(photos)) return [];
  return [...new Set(
    photos
      .map((p) => String(p ?? '').trim())
      .filter((p) => p.startsWith('/static/') || /^https?:\/\//i.test(p))
  )];
}

function assertVersion(task, version) {
  if (version === undefined || version === null || version === '') throw errParam('请携带任务版本号 version');
  if (Number(task.version) !== Number(version)) throw errState('任务状态已变化，请刷新后重试');
}

async function lockTask(conn, taskId) {
  const [rows] = await conn.query(
    'SELECT * FROM shipping_task WHERE id = ? AND deleted = 0 FOR UPDATE',
    [Number(taskId)]
  );
  if (!rows.length) throw errNotFound('任务不存在');
  return rows[0];
}

async function writeStatusLog(conn, { taskId, taskNo, fromStatus, toStatus, source, operator, remark, photos }) {
  await conn.query(
    `INSERT INTO task_status_log
      (task_id, task_no, from_status, to_status, source, operator, remark, photos, create_name, update_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      taskId, taskNo, fromStatus ?? null, toStatus, source, operator,
      cutStr(remark, 255), photos && photos.length ? JSON.stringify(photos) : null,
      operator, operator,
    ]
  );
}

async function saveFiles(conn, { task, bizType, photos, uploaderType, uploaderId, uploaderName }) {
  for (const url of photos) {
    await conn.query(
      `INSERT INTO task_file
        (task_id, task_no, biz_type, file_url, file_type, uploader_type, uploader_id, uploader_name)
       VALUES (?, ?, ?, ?, 'IMAGE', ?, ?, ?)`,
      [task.id, task.task_no, bizType, url, uploaderType, uploaderId ?? null, uploaderName ?? null]
    );
  }
}

/** 承运商接单并指派司机 */
async function assignDriver({ taskId, carrierId, carrierName, driverId, transportNo, planPickupDate, estimatedArriveTime, version, operator, operatorName }) {
  const carrierTransportNo = String(transportNo ?? '').trim();
  if (!carrierTransportNo) throw errParam('请填写承运单号');
  if (carrierTransportNo.length > 64) throw errParam('承运单号不能超过 64 字');
  const pickupDate = String(planPickupDate ?? '').trim();
  const parsedPickupDate = new Date(`${pickupDate}T00:00:00`);
  if (!pickupDate || Number.isNaN(parsedPickupDate.getTime()) || localDateStr(parsedPickupDate) !== pickupDate) {
    throw errParam('请选择有效的计划提车日期');
  }
  const estimatedText = String(estimatedArriveTime ?? '').trim();
  const parsedEstimated = new Date(estimatedText.replace(' ', 'T'));
  if (!estimatedText || Number.isNaN(parsedEstimated.getTime())) throw errParam('请选择有效的预计到达时间');
  const estimated = localDateTime(parsedEstimated);

  const result = await withTransaction(async (conn) => {
    const task = await lockTask(conn, taskId);
    assertVersion(task, version);
    if (Number(task.carrier_id) !== Number(carrierId)) throw errBiz('该任务不属于当前承运商');
    if (task.status !== 'DISPATCHED') throw errState('仅「已派单」任务可以接单指派司机');

    const [drivers] = await conn.query('SELECT * FROM driver WHERE id = ? AND deleted = 0', [Number(driverId)]);
    if (!drivers.length) throw errNotFound('司机不存在');
    const driver = drivers[0];
    if (Number(driver.status) !== 1) throw errBiz('该司机已停用，不可分派任务');
    if (driver.license_valid_to && String(driver.license_valid_to) < localDateStr()) {
      throw errBiz(`司机「${driver.driver_name}」驾驶证已过期，不可分派`);
    }
    if (Number(driver.carrier_id) !== Number(carrierId)) {
      throw errBiz('该司机不属于当前承运商，请先在司机管理中新增');
    }

    await conn.query(
      `UPDATE shipping_task
         SET status = 'CARRIER_ACCEPTED', driver_id = ?, transport_no = ?, plan_pickup_date = ?,
             estimated_arrive_time = ?, version = version + 1, update_name = ?
       WHERE id = ? AND version = ?`,
      [driver.id, carrierTransportNo, pickupDate, estimated, operatorName, task.id, task.version]
    );
    await conn.query(
      `INSERT INTO dispatch_record
        (task_id, task_no, action, carrier_id, driver_id, dispatch_person, dispatch_time, remark, create_name, update_name)
       VALUES (?, ?, 'ASSIGN', ?, ?, ?, NOW(), ?, ?, ?)`,
      [
        task.id, task.task_no, carrierId, driver.id, operatorName,
        `承运商接单并指派司机：${driver.driver_name}`, operatorName, operatorName,
      ]
    );
    await writeStatusLog(conn, {
      taskId: task.id, taskNo: task.task_no,
      fromStatus: 'DISPATCHED', toStatus: 'CARRIER_ACCEPTED',
      source: 'CARRIER', operator: carrierName,
      remark: `承运商确认接单，指派司机：${driver.driver_name}（${driver.phone}），承运单号 ${carrierTransportNo}，预计到达 ${estimated}`,
    });

    return { task, driver, version: Number(task.version) + 1 };
  });

  await notify({
    receiverType: 'DRIVER', receiverId: result.driver.id, phone: result.driver.phone,
    driverId: result.driver.id,
    title: '新任务指派',
    content: `任务 ${result.task.task_no} 已指派给您，请前往 ${result.task.ship_location || '发运地点'} 提车。`,
    bizType: 'ASSIGN', bizId: result.task.id,
    channels: ['INBOX', 'SMS', 'WECHAT'],
  });

  return {
    task_id: result.task.id,
    task_no: result.task.task_no,
    status: 'CARRIER_ACCEPTED',
    version: result.version,
    driver_id: result.driver.id,
    driver_name: result.driver.driver_name,
    transport_no: carrierTransportNo,
    estimated_arrive_time: estimated,
  };
}

/** 司机确认提车（照片强制） */
async function pickupTask({ taskId, driverId, version, photos, pickupDate, operator }) {
  const list = normalizePhotos(photos);
  if (list.length < PICKUP_PHOTO_MIN) {
    throw errParam(`提车照片为必传项，至少上传 ${PICKUP_PHOTO_MIN} 张`);
  }
  let shipTime = null;
  if (pickupDate) {
    const raw = String(pickupDate).trim().replace('T', ' ');
    if (!/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(raw)) {
      throw errParam('实际提车时间格式不正确，应为 YYYY-MM-DD HH:mm:ss');
    }
    // 仅传日期时沿用 09:00:00，兼容旧调用；传时分则按分钟补齐秒
    if (raw.length === 10) shipTime = `${raw} 09:00:00`;
    else if (raw.length === 16) shipTime = `${raw}:00`;
    else shipTime = raw;
    if (shipTime > localDateTime()) {
      throw errParam('实际提车时间不能晚于当前时间');
    }
  }

  const result = await withTransaction(async (conn) => {
    const task = await lockTask(conn, taskId);
    assertVersion(task, version);
    if (Number(task.driver_id) !== Number(driverId)) throw errBiz('该任务未指派给您');
    if (task.status !== 'CARRIER_ACCEPTED') {
      throw errState(`当前状态（${task.status}）不允许确认提车`);
    }

    const manual = await applyManualPickup(conn, {
      task, shipTime, operator, source: 'DRIVER', photos: list,
    });
    if (manual) {
      await saveFiles(conn, {
        task, bizType: 'PICKUP', photos: list, uploaderType: 'DRIVER', uploaderId: driverId, uploaderName: operator,
      });
      return { task, version: manual.version, status: 'IN_TRANSIT', esignOutboundId: manual.esignOutboundId, manual: true };
    }

    await conn.query(
      `UPDATE shipping_task
         SET status = 'PICKED', ship_time = COALESCE(?, NOW()), version = version + 1, update_name = ?
       WHERE id = ? AND version = ?`,
      [shipTime, operator, task.id, task.version]
    );
    await saveFiles(conn, {
      task, bizType: 'PICKUP', photos: list, uploaderType: 'DRIVER', uploaderId: driverId, uploaderName: operator,
    });
    await writeStatusLog(conn, {
      taskId: task.id, taskNo: task.task_no,
      fromStatus: 'CARRIER_ACCEPTED', toStatus: 'PICKED',
      source: 'DRIVER', operator,
      remark: `司机确认提车，上传 ${list.length} 张照片${shipTime ? `，实际提车时间 ${shipTime}` : ''}`,
      photos: list,
    });
    return { task, version: Number(task.version) + 1, status: 'PICKED', manual: false };
  });

  if (result.esignOutboundId) {
    try {
      await pushEsignCreate(result.esignOutboundId);
    } catch (error) {
      console.error(`[电子签外呼] ${result.task.task_no} 失败：${error.message}`);
    }
  }
  if (result.manual) scheduleRemainingRefresh(result.task.id);

  await notify({
    receiverType: 'CARRIER', receiverId: result.task.carrier_id,
    title: result.manual ? '司机已提车，任务在途' : '司机已提车',
    content: result.manual
      ? `任务 ${result.task.task_no} 司机 ${operator} 已确认提车，任务已进入在途。`
      : `任务 ${result.task.task_no} 司机 ${operator} 已确认提车，等待仓库出库。`,
    bizType: 'PICKUP', bizId: result.task.id, channels: ['INBOX'],
  });

  return {
    task_id: result.task.id,
    task_no: result.task.task_no,
    status: result.status,
    version: result.version,
  };
}

/** 司机确认到达（必须已出库进入在途；承运商回传运费必填） */
async function arriveTask({ taskId, driverId, version, photos, actualFreight, longitude, latitude, locationDesc, exceptionFee, exceptionDesc, arriveTime, operator }) {
  const freight = assertAmount(actualFreight, { label: '实际运费' });
  const list = normalizePhotos(photos);

  let dateTime = null;
  if (arriveTime) {
    const normalized = String(arriveTime).trim().replace(' ', 'T');
    const d = new Date(normalized);
    if (Number.isNaN(d.getTime())) throw errParam('到达时间格式不正确');
    dateTime = localDateTime(d);
    if (dateTime > localDateTime()) throw errParam('到达时间不能晚于当前时间');
  }

  const result = await withTransaction(async (conn) => {
    const task = await lockTask(conn, taskId);
    assertVersion(task, version);
    if (Number(task.driver_id) !== Number(driverId)) throw errBiz('该任务未指派给您');
    if (task.status !== 'IN_TRANSIT') {
      throw errState('仅「在途」状态可以确认到达，请等待仓库出库');
    }
    if (dateTime && task.ship_time && dateTime < String(task.ship_time)) {
      throw errBiz(`到达时间不能早于提车时间（${task.ship_time}）`);
    }

    const [vehicles] = await conn.query(
      'SELECT id, vin FROM shipping_task_vehicle WHERE task_id = ? AND deleted = 0',
      [task.id]
    );
    if (vehicles.length !== 1) throw errBiz('任务车辆明细异常（一车一单应为 1 台车），请联系管理员');

    const actuals = await buildArrivalActuals(task, { longitude, latitude, locationDesc, exceptionFee, exceptionDesc }, false);
    const finalMileage = actuals.actualMileage;
    const actualCalc = await calcActualFreight(task.carrier_id, finalMileage, conn);
    const actualCalcFreight = actualCalc?.plan_freight ?? null;
    const upstreamPlanFreight = task.task_source === 'MANUAL' ? null : (task.crm_plan_freight ?? null);
    const stpPlanFreight = task.plan_freight ?? null;
    const storedArrive = dateTime || localDateTime();
    const delay = delayMinutes(storedArrive, task.predicted_arrive_time);

    await conn.query(
      `UPDATE shipping_task
         SET status = 'ARRIVED', arrive_time = ?,
             carrier_reported_freight = ?, actual_calc_freight = ?,
             actual_mileage = ?, actual_start_address = ?, actual_start_longitude = ?, actual_start_latitude = ?,
             actual_end_address = ?, actual_end_longitude = ?, actual_end_latitude = ?,
             exception_fee = ?, exception_desc = ?, delay_minutes = ?, remaining_minutes = NULL,
             version = version + 1, update_name = ?
       WHERE id = ? AND version = ?`,
      [
        storedArrive, freight, actualCalcFreight, actuals.actualMileage,
        actuals.actualStartAddress, actuals.actualStartLongitude, actuals.actualStartLatitude,
        actuals.actualEndAddress, actuals.actualEndLongitude, actuals.actualEndLatitude,
        actuals.exceptionFee, actuals.exceptionDesc, delay, operator, task.id, task.version,
      ]
    );
    await saveFiles(conn, {
      task, bizType: 'ARRIVE', photos: list, uploaderType: 'DRIVER', uploaderId: driverId, uploaderName: operator,
    });
    await writeStatusLog(conn, {
      taskId: task.id, taskNo: task.task_no,
      fromStatus: 'IN_TRANSIT', toStatus: 'ARRIVED',
      source: 'DRIVER', operator,
      remark: `司机确认到达，实际运费 ${freight}${Number(actuals.exceptionFee) > 0 ? `，异常费用 ${actuals.exceptionFee}` : ''}${finalMileage !== null ? `，实际里程 ${finalMileage} km` : ''}${dateTime ? `，到达时间 ${dateTime}` : ''}`,
      photos: list,
    });

    const [bills] = await conn.query(
      'SELECT * FROM freight_bill WHERE task_id = ? AND deleted = 0 FOR UPDATE',
      [task.id]
    );
    let freightNo = bills[0]?.freight_no ?? null;
    if (!bills.length) {
      freightNo = await nextSeq('YF', conn);
      await conn.query(
        `INSERT INTO freight_bill
          (freight_no, task_id, task_no, carrier_id, driver_id, start_location, end_location, mileage, stp_plan_mileage,
           actual_mileage, actual_start_address, actual_end_address,
           upstream_plan_freight, stp_plan_freight, plan_freight, carrier_reported_freight, actual_calc_freight, pending_freight, actual_freight,
           exception_fee, exception_desc, reconcile_status, create_name, update_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
          freightNo, task.id, task.task_no, task.carrier_id, task.driver_id,
          task.pickup_address || task.ship_location, task.delivery_address || task.delivery_area,
          task.mileage, task.route_mileage, actuals.actualMileage, actuals.actualStartAddress, actuals.actualEndAddress,
          upstreamPlanFreight, stpPlanFreight, task.plan_freight, freight, actualCalcFreight, freight, null,
          actuals.exceptionFee, actuals.exceptionDesc, operator, operator,
        ]
      );
    }
    return { task, version: Number(task.version) + 1, freightNo, actuals };
  });

  await notify({
    receiverType: 'CARRIER', receiverId: result.task.carrier_id,
    title: '司机已到达',
    content: `任务 ${result.task.task_no} 司机 ${operator} 已确认到达，运费单 ${result.freightNo} 待对账。`,
    bizType: 'ARRIVE', bizId: result.task.id, channels: ['INBOX'],
  });

  return {
    task_id: result.task.id,
    task_no: result.task.task_no,
    status: 'ARRIVED',
    version: result.version,
    freight_no: result.freightNo,
    actual_mileage: result.actuals.actualMileage,
    exception_fee: result.actuals.exceptionFee,
  };
}

/** 司机结单 */
async function finishTask({ taskId, driverId, version, photos, receiver, remark, operator }) {
  const list = normalizePhotos(photos);
  const result = await withTransaction(async (conn) => {
    const task = await lockTask(conn, taskId);
    assertVersion(task, version);
    if (Number(task.driver_id) !== Number(driverId)) throw errBiz('该任务未指派给您');
    if (task.status !== 'ARRIVED') throw errState('仅「已到达」任务可以结单');

    await conn.query(
      `UPDATE shipping_task
         SET status = 'FINISHED', finish_time = NOW(), remaining_minutes = NULL, version = version + 1, update_name = ?
       WHERE id = ? AND version = ?`,
      [operator, task.id, task.version]
    );
    await conn.query(
      'UPDATE freight_bill SET finish_time = NOW(), update_name = ? WHERE task_id = ? AND deleted = 0',
      [operator, task.id]
    );
    await saveFiles(conn, {
      task, bizType: 'FINISH', photos: list, uploaderType: 'DRIVER', uploaderId: driverId, uploaderName: operator,
    });
    await writeStatusLog(conn, {
      taskId: task.id, taskNo: task.task_no,
      fromStatus: 'ARRIVED', toStatus: 'FINISHED',
      source: 'DRIVER', operator,
      remark: `司机完成客户交接并结单${receiver ? `，接车人：${receiver}` : ''}${remark ? `，备注：${remark}` : ''}`,
      photos: list,
    });
    return { task, version: Number(task.version) + 1 };
  });

  await notify({
    receiverType: 'CARRIER', receiverId: result.task.carrier_id,
    title: '任务已结单',
    content: `任务 ${result.task.task_no} 司机 ${operator} 已完成交接并结单。`,
    bizType: 'FINISH', bizId: result.task.id, channels: ['INBOX'],
  });

  return { task_id: result.task.id, task_no: result.task.task_no, status: 'FINISHED', version: result.version };
}

/** 演示用：模拟 WMS 出库（PICKED → OUTBOUND → IN_TRANSIT） */
async function devWmsOutbound({ taskId }) {
  const result = await withTransaction(async (conn) => {
    const task = await lockTask(conn, taskId);
    if (task.status !== 'PICKED') {
      throw errState(`仅「已提车」任务可模拟出库，当前状态 ${task.status}`);
    }
    await conn.query(
      `UPDATE shipping_task
         SET status = 'IN_TRANSIT', outbound_date = NOW(), version = version + 1, update_name = 'WMS 系统'
       WHERE id = ? AND version = ?`,
      [task.id, task.version]
    );
    await writeStatusLog(conn, {
      taskId: task.id, taskNo: task.task_no, fromStatus: 'PICKED', toStatus: 'OUTBOUND',
      source: 'WMS', operator: 'WMS 系统', remark: 'WMS出库回传，车辆已出库（演示）',
    });
    await writeStatusLog(conn, {
      taskId: task.id, taskNo: task.task_no, fromStatus: 'OUTBOUND', toStatus: 'IN_TRANSIT',
      source: 'WMS', operator: 'WMS 系统', remark: '出库完成，车辆已进入在途运输（演示）',
    });
    return { task_id: task.id, task_no: task.task_no, status: 'IN_TRANSIT', version: Number(task.version) + 1 };
  });
  scheduleRemainingRefresh(result.task_id);
  return result;
}

/** CRM 下发发运申请这类入站生成待派单，不进入运输日志轴；手工建单 source=STP 应正常展示 */
function isInboundTrigger(log) {
  const from = log.from_status == null ? '' : String(log.from_status).trim();
  if (from) return false;
  if (String(log.source || '').toUpperCase() === 'CRM') return true;
  return /下发发运申请|接收\s*CRM\s*发运申请/.test(String(log.remark || ''));
}

/** 日志轴标题用结果态，不再用「调度派单 / 司机提车发运」这类动作名 */
function statusLogName(log) {
  if (isInboundTrigger(log)) return 'CRM 下发发运申请';
  const names = {
    WAIT_DISPATCH: '待派单',
    DISPATCHED: '已派单',
    CARRIER_ACCEPTED: '承运商已接单',
    PICKED: '已提车',
    OUTBOUND: '已出库',
    IN_TRANSIT: '在途',
    ARRIVED: '已到达',
    FINISHED: '已完结',
    CANCELLED: '已取消',
    FINISH_BY_CARRIER: '承运商已结单',
    FINISH_AFTER_NO_ESIGN: '已结单',
  };
  return names[log.to_status] || log.to_status;
}

function statusFromName(status) {
  if (!status) return null;
  const names = {
    WAIT_DISPATCH: '待派单',
    PENDING: '待提交',
    DISPATCHED: '待接单',
    CARRIER_ACCEPTED: '待提车',
    PICKED: '已提车',
    OUTBOUND: '已出库',
    IN_TRANSIT: '在途',
    ARRIVED: '待结单',
    FINISHED: '任务完成',
    CANCELLED: '已取消',
  };
  return names[status] || status;
}

function withStatusLogNames(logs) {
  return logs.filter((log) => !isInboundTrigger(log)).map((log) => ({
    ...log,
    from_status_name: statusFromName(log.from_status),
    to_status_name: statusLogName(log),
  }));
}

module.exports = {
  withStatusLogNames,
  PICKUP_PHOTO_MIN,
  assignDriver,
  pickupTask,
  arriveTask,
  finishTask,
  devWmsOutbound,
};
