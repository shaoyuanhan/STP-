/**
 * 试用车 / 验证车提车：先记 CARRIER_ACCEPTED → PICKED，再在同一事务推进为 IN_TRANSIT。
 * 不调用 WMS，不创建电子签。手工整车单不走这里。
 */
const { cutStr } = require('../helpers');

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

async function applyTrialPickup(conn, { task, shipTime, operator, source, photos }) {
  if (!['TRIAL', 'VALIDATION'].includes(task.task_type) || task.status !== 'CARRIER_ACCEPTED') return null;

  const isValidation = task.task_type === 'VALIDATION';
  const typeLabel = isValidation ? '验证车' : '试用车';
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
  const photoNote = photos && photos.length ? `，${photos.length} 张提车照片已同步` : '';

  await writeLog(conn, {
    taskId: task.id,
    taskNo: task.task_no,
    fromStatus: 'CARRIER_ACCEPTED',
    toStatus: 'PICKED',
    source,
    operator,
    photos,
    remark: `司机确认提车${actualShip ? `，实际提车时间 ${actualShip}` : ''}${photoNote}`,
  });
  await writeLog(conn, {
    taskId: task.id,
    taskNo: task.task_no,
    fromStatus: 'PICKED',
    toStatus: 'IN_TRANSIT',
    source: 'STP',
    operator,
    remark: `${typeLabel}不经 WMS 出库，提车完成自动进入在途`,
  });

  return {
    trial: !isValidation,
    validation: isValidation,
    taskId: task.id,
    taskNo: task.task_no,
    status: 'IN_TRANSIT',
    version: Number(task.version) + 1,
    refreshRemaining: true,
    message: `提车确认成功，${typeLabel}已进入在途`,
  };
}

module.exports = { applyTrialPickup };
