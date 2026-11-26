/**
 * 手工单提车后通知 CRM 创建电子签。
 * 未配置 CRM_ESIGN_CREATE_URL 时本地模拟；CRM_ESIGN_CREATE_MOCK=fail 强制失败，供补偿验收。
 */
const { query } = require('../db');

const ESIGN_CREATE_PUSH_CRM = 'ESIGN_CREATE_PUSH_CRM';
const MAX_RETRY = 5;
const RETRY_BACKOFF_MS = 5 * 60 * 1000;

function buildEsignCreatePayload({ task, vehicle, driverName, driverPhone, carrierName, shipTime }) {
  return {
    taskNo: task.task_no,
    orderNo: task.order_no || null,
    applyNo: task.apply_no || null,
    vin: vehicle?.vin || null,
    vehicleModel: vehicle?.vehicle_model || null,
    customerName: task.customer_name || null,
    carrierId: task.carrier_id || null,
    carrierName: carrierName || null,
    driverName: driverName || null,
    driverPhone: driverPhone || null,
    shipTime: shipTime || null,
    pickupArea: task.pickup_area || null,
    pickupAddress: task.pickup_address || null,
    deliveryArea: task.delivery_area || null,
    deliveryAddress: task.delivery_address || null,
    receiverName: task.receiver_name || null,
    receiverPhone: task.receiver_phone || null,
    wmsStockStatus: task.wms_stock_status || null,
  };
}

async function insertEsignOutbound(conn, payload) {
  const requestUrl = String(process.env.CRM_ESIGN_CREATE_URL || '').trim() || null;
  const [result] = await conn.query(
    `INSERT INTO outbound_retry_record
      (biz_type, biz_no, target_system, request_url, request_body,
       retry_count, max_retry_count, next_retry_time, status,
       create_name, update_name, carrier_id)
     VALUES (?, ?, 'CRM', ?, ?, 0, ?, NULL, 'WAIT', 'STP 系统', 'STP 系统', ?)`,
    [
      ESIGN_CREATE_PUSH_CRM,
      payload.taskNo,
      requestUrl,
      JSON.stringify(payload),
      MAX_RETRY,
      payload.carrierId || null,
    ],
  );
  return result.insertId;
}

async function postCrmEsign(record) {
  if (String(process.env.CRM_ESIGN_CREATE_MOCK || '').trim() === 'fail') {
    return { success: false, message: 'CRM 电子签创建模拟失败' };
  }
  const url = String(process.env.CRM_ESIGN_CREATE_URL || record.request_url || '').trim();
  if (!url || url.startsWith('/')) {
    return { success: true, message: 'CRM 电子签创建模拟成功' };
  }
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: record.request_body || '{}',
    });
    if (!response.ok) return { success: false, message: `CRM 返回 HTTP ${response.status}` };
    return { success: true, message: 'CRM 已接收电子签创建' };
  } catch (error) {
    return { success: false, message: error.message || 'CRM 电子签创建请求失败' };
  }
}

/** 事务已提交后调用。失败不抛给提车接口，记录留在补偿队列。 */
async function pushEsignCreate(id) {
  const rows = await query('SELECT * FROM outbound_retry_record WHERE id = ? AND deleted = 0', [id]);
  const record = rows[0];
  if (!record || record.biz_type !== ESIGN_CREATE_PUSH_CRM || record.status === 'SUCCESS') return record || null;
  const outcome = await postCrmEsign(record);
  if (outcome.success) {
    await query(
      `UPDATE outbound_retry_record
         SET status = 'SUCCESS', next_retry_time = NULL, last_error = NULL,
             response_body = ?, update_name = 'STP 系统', update_at = NOW()
       WHERE id = ?`,
      [JSON.stringify({ code: '00000', message: outcome.message }), id],
    );
    return { ...record, status: 'SUCCESS' };
  }
  await query(
    `UPDATE outbound_retry_record
       SET status = 'WAIT', retry_count = 1, next_retry_time = ?, last_error = ?,
           response_body = ?, update_name = 'STP 系统', update_at = NOW()
     WHERE id = ? AND status = 'WAIT'`,
    [
      new Date(Date.now() + RETRY_BACKOFF_MS),
      outcome.message,
      JSON.stringify({ code: 'A0002', message: outcome.message }),
      id,
    ],
  );
  return { ...record, status: 'WAIT', retry_count: 1 };
}

module.exports = {
  ESIGN_CREATE_PUSH_CRM,
  MAX_RETRY,
  buildEsignCreatePayload,
  insertEsignOutbound,
  postCrmEsign,
  pushEsignCreate,
};
