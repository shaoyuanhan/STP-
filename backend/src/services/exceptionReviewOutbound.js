const EXCEPTION_REVIEW_PUSH_SQ = 'EXCEPTION_REVIEW_PUSH_SQ';
const EXCEPTION_REVIEW_PUSH_URL = '/open-api/transport-exception/review-result';

function buildExceptionReviewPayload(exception, task) {
  return {
    reportNo: exception.report_no,
    taskNo: task.task_no,
    result: exception.status,
    beforePredictedArriveTime: exception.before_predicted_arrive_time || null,
    approvedArriveTime: exception.approved_arrive_time || null,
    reviewComment: exception.review_comment || null,
    reviewerName: exception.reviewer_name || null,
    reviewTime: exception.review_time,
  };
}

function simulateExceptionReviewOutcome(record, task) {
  if (!task) return { success: false, message: '狮桥模拟返回业务错误：发运任务不存在' };
  let body;
  try {
    body = JSON.parse(record.request_body || '{}');
  } catch (_) {
    return { success: false, message: '狮桥模拟返回业务错误：请求报文不是合法 JSON' };
  }
  if (!body.taskNo || body.taskNo !== task.task_no) {
    return { success: false, message: '狮桥模拟返回业务错误：任务单号不一致' };
  }
  if (!['APPROVED', 'REJECTED'].includes(body.result)) {
    return { success: false, message: '狮桥模拟返回业务错误：审批结果不正确' };
  }
  return { success: true, message: '狮桥模拟接收成功' };
}

async function createExceptionReviewOutbound(conn, { exception, task, operator }) {
  const requestBody = JSON.stringify(buildExceptionReviewPayload(exception, task));
  const outcome = simulateExceptionReviewOutcome({ request_body: requestBody }, task);
  const responseBody = JSON.stringify(outcome.success
    ? { code: '00000', message: 'success' }
    : { code: 'A0002', message: outcome.message });
  const nextRetryTime = outcome.success ? null : new Date(Date.now() + 5 * 60 * 1000);
  const status = outcome.success ? 'SUCCESS' : 'WAIT';
  const [result] = await conn.query(
    `INSERT INTO outbound_retry_record
      (biz_type, biz_no, target_system, request_url, request_body, response_body,
       retry_count, max_retry_count, next_retry_time, status, last_error,
       create_id, create_name, update_id, update_name, carrier_id)
     VALUES (?, ?, 'SQ', ?, ?, ?, 0, 3, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      EXCEPTION_REVIEW_PUSH_SQ, exception.report_no, EXCEPTION_REVIEW_PUSH_URL,
      requestBody, responseBody, nextRetryTime, status, outcome.success ? null : outcome.message,
      operator.id, operator.name, operator.id, operator.name, task.carrier_id || null,
    ],
  );
  return { id: result.insertId, status, message: outcome.message };
}

module.exports = {
  EXCEPTION_REVIEW_PUSH_SQ,
  EXCEPTION_REVIEW_PUSH_URL,
  buildExceptionReviewPayload,
  simulateExceptionReviewOutcome,
  createExceptionReviewOutbound,
};
