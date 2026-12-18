/**
 * VDM 验证车回传服务（走 outbound_retry_record 出站队列）。
 * 覆盖：
 *   - VDM_ACCEPT_PUSH：狮桥接单回传（承运公司、运单号、驾驶员姓名、驾驶证号、联系方式、托运车牌号、司机预计提车时间）
 *   - VDM_ARRIVE_PUSH：司机到达回传并通知对应人（申请人/ID、当前车辆负责人、收货联系人/电话、到达时间/位置/里程/照片）
 *   - VDM_PHOTOS_PUSH：提车/到达照片全量更新回传
 *   - VDM_STATUS_PUSH：其他状态节点同步（提车、完结、取消）
 * 未配置 VDM_CALLBACK_URL 时本地模拟成功；VDM_CALLBACK_MOCK=fail 强制失败，供补偿验收。
 */
const { query } = require('../db');

const VDM_ACCEPT_PUSH = 'VDM_ACCEPT_PUSH';
const VDM_ARRIVE_PUSH = 'VDM_ARRIVE_PUSH';
const VDM_PHOTOS_PUSH = 'VDM_PHOTOS_PUSH';
const VDM_STATUS_PUSH = 'VDM_STATUS_PUSH';
const VDM_ABNORMAL_END_PUSH = 'VDM_ABNORMAL_END_PUSH';
const VDM_BIZ_TYPES = new Set([VDM_ACCEPT_PUSH, VDM_ARRIVE_PUSH, VDM_PHOTOS_PUSH, VDM_STATUS_PUSH, VDM_ABNORMAL_END_PUSH]);
const MAX_RETRY = 5;
const RETRY_BACKOFF_MS = 5 * 60 * 1000;

function isVdmTask(task) {
  return task?.task_source === 'VDM' || task?.task_type === 'VALIDATION';
}

async function insertVdmOutbound(conn, { bizType, taskNo, carrierId = null, payload }) {
  const requestUrl = String(process.env.VDM_CALLBACK_URL || '').trim() || null;
  const [result] = await conn.query(
    `INSERT INTO outbound_retry_record
      (biz_type, biz_no, target_system, request_url, request_body,
       retry_count, max_retry_count, next_retry_time, status,
       create_name, update_name, carrier_id)
     VALUES (?, ?, 'VDM', ?, ?, 0, ?, NULL, 'WAIT', 'STP 系统', 'STP 系统', ?)`,
    [
      bizType,
      taskNo,
      requestUrl,
      JSON.stringify(payload),
      MAX_RETRY,
      carrierId || null,
    ],
  );
  return result.insertId;
}

async function postVdmCallback(record) {
  if (String(process.env.VDM_CALLBACK_MOCK || '').trim() === 'fail') {
    return { success: false, message: 'VDM 回调模拟失败' };
  }
  const url = String(process.env.VDM_CALLBACK_URL || record.request_url || '').trim();
  if (!url || url.startsWith('/')) {
    return { success: true, message: 'VDM 回调模拟推送成功' };
  }
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: record.request_body || '{}',
      signal: AbortSignal.timeout(8000),
    });
    const text = await response.text().catch(() => '');
    if (!response.ok) return { success: false, message: `VDM 返回 HTTP ${response.status}${text ? `：${text.slice(0, 120)}` : ''}` };
    return { success: true, message: 'VDM 回调推送成功', responseText: text };
  } catch (error) {
    return { success: false, message: `调用 VDM 回调接口失败：${error.message}` };
  }
}

async function dispatchVdmOutbound(recordId) {
  if (!recordId) return;
  const [record] = await query('SELECT * FROM outbound_retry_record WHERE id = ?', [recordId]);
  if (!record || record.status === 'SUCCESS') return;
  const outcome = await postVdmCallback(record);
  if (outcome.success) {
    await query(
      `UPDATE outbound_retry_record
          SET status = 'SUCCESS', next_retry_time = NULL, last_error = NULL,
              response_body = ?, update_name = 'STP 系统', update_at = NOW()
        WHERE id = ?`,
      [JSON.stringify({ code: '00000', message: outcome.message }), recordId],
    );
    return;
  }
  const nextAt = new Date(Date.now() + RETRY_BACKOFF_MS);
  await query(
    `UPDATE outbound_retry_record
        SET retry_count = retry_count + 1, status = 'WAIT', next_retry_time = ?,
            last_error = ?, update_name = 'STP 系统', update_at = NOW()
      WHERE id = ?`,
    [nextAt, outcome.message, recordId],
  );
}

module.exports = {
  VDM_ACCEPT_PUSH,
  VDM_ARRIVE_PUSH,
  VDM_PHOTOS_PUSH,
  VDM_STATUS_PUSH,
  VDM_ABNORMAL_END_PUSH,
  VDM_BIZ_TYPES,
  isVdmTask,
  insertVdmOutbound,
  postVdmCallback,
  dispatchVdmOutbound,
};
