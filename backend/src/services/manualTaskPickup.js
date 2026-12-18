/**
 * 手工单提车：CARRIER_ACCEPTED 同一事务进入 IN_TRANSIT。
 * CRM 单返回 null，由原提车入口继续写成 PICKED。
 */
const { cutStr } = require('../helpers');
const { buildEsignCreatePayload, insertEsignOutbound } = require('./esignCreate');

async function writeLog(conn, { taskId, taskNo, fromStatus, toStatus, source, operator, remark, photos }) {
  await conn.query(
    `INSERT INTO task_status_log
      (task_id, task_no, from_status, to_status, source, operator, remark, photos, create_name, update_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      taskId, taskNo, fromStatus, toStatus, source, operator,
      cutStr(remark, 255),
      photos && photos.length ? JSON.stringify(photos) : null,
      operator, operator,
    ],
  );
}

async function applyManualPickup(conn, { task, shipTime, operator, source, photos }) {
  if (task.task_source !== 'MANUAL' || task.status !== 'CARRIER_ACCEPTED') return null;

  const photosJson = photos && photos.length ? JSON.stringify(photos) : null;
  await conn.query(
    `UPDATE shipping_task
       SET status = 'IN_TRANSIT', ship_time = COALESCE(?, NOW()),
           pickup_photos = COALESCE(?, pickup_photos),
           version = version + 1, update_name = ?
     WHERE id = ? AND version = ?`,
    [shipTime || null, photosJson, operator, task.id, task.version],
  );
  const [fresh] = await conn.query('SELECT ship_time FROM shipping_task WHERE id = ?', [task.id]);
  const actualShip = fresh[0]?.ship_time || shipTime || null;
  const needEsign = Number(task.need_esign) === 1;
  const photoNote = photos && photos.length ? `，${photos.length} 张提车照片已同步` : '';
  const esignNote = needEsign ? '' : '。本次运输免创建电子签';

  await writeLog(conn, {
    taskId: task.id,
    taskNo: task.task_no,
    fromStatus: 'CARRIER_ACCEPTED',
    toStatus: 'PICKED',
    source,
    operator,
    photos,
    remark: `司机确认提车${actualShip ? `，实际提车时间 ${actualShip}` : ''}${photoNote}${esignNote}`,
  });
  await writeLog(conn, {
    taskId: task.id,
    taskNo: task.task_no,
    fromStatus: 'PICKED',
    toStatus: 'IN_TRANSIT',
    source: 'STP',
    operator,
    remark: '手工建单不经 WMS 出库，提车完成自动进入在途',
  });

  let esignOutboundId = null;
  if (needEsign) {
    const [vehicles] = await conn.query(
      'SELECT vin, vehicle_model FROM shipping_task_vehicle WHERE task_id = ? AND deleted = 0 ORDER BY id LIMIT 1',
      [task.id],
    );
    let driverName = null;
    let driverPhone = null;
    let carrierName = null;
    if (task.driver_id) {
      const [drivers] = await conn.query('SELECT driver_name, phone FROM driver WHERE id = ?', [task.driver_id]);
      driverName = drivers[0]?.driver_name || null;
      driverPhone = drivers[0]?.phone || null;
    }
    if (task.carrier_id) {
      const [carriers] = await conn.query('SELECT carrier_name FROM carrier WHERE id = ?', [task.carrier_id]);
      carrierName = carriers[0]?.carrier_name || null;
    }
    const payload = buildEsignCreatePayload({
      task,
      vehicle: vehicles[0],
      driverName,
      driverPhone,
      carrierName,
      shipTime: actualShip,
    });
    esignOutboundId = await insertEsignOutbound(conn, payload);
  }

  return {
    manual: true,
    taskId: task.id,
    taskNo: task.task_no,
    status: 'IN_TRANSIT',
    version: Number(task.version) + 1,
    esignOutboundId,
    needEsign,
    refreshRemaining: true,
    message: '提车确认成功，任务已进入在途',
  };
}

module.exports = { applyManualPickup };
