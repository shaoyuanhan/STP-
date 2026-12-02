const test = require('node:test');
const assert = require('node:assert/strict');
const {
  EXCEPTION_REVIEW_PUSH_SQ,
  EXCEPTION_REVIEW_PUSH_URL,
  buildExceptionReviewPayload,
  simulateExceptionReviewOutcome,
  createExceptionReviewOutbound,
} = require('../src/services/exceptionReviewOutbound');
const { PRE_ARRIVAL_TASK_STATUSES } = require('../src/helpers');
const { nextSeq } = require('../src/db');
const { calculateApprovedTaskTiming } = require('../src/routes/transportExceptions');

const exception = {
  report_no: 'YC20261113000001',
  status: 'APPROVED',
  before_predicted_arrive_time: '2026-11-15 18:00:00',
  approved_arrive_time: '2026-11-16 12:00:00',
  review_comment: '同意延期',
  reviewer_name: '调度员',
  review_time: '2026-11-13 10:30:00',
};
const task = { task_no: 'FY202611130001', carrier_id: 8, status: 'IN_TRANSIT' };

test('异常上报仅开放到实际到达前', () => {
  assert.deepEqual(PRE_ARRIVAL_TASK_STATUSES, [
    'WAIT_DISPATCH', 'DISPATCHED', 'CARRIER_ACCEPTED', 'PICKED', 'OUTBOUND', 'IN_TRANSIT',
  ]);
  assert.equal(PRE_ARRIVAL_TASK_STATUSES.includes('ARRIVED'), false);
  assert.equal(PRE_ARRIVAL_TASK_STATUSES.includes('FINISHED'), false);
  assert.equal(PRE_ARRIVAL_TASK_STATUSES.includes('CANCELLED'), false);
});

test('异常编号按日期和六位每日序列生成', async () => {
  const conn = {
    query: async (sql) => {
      if (sql.startsWith('UPDATE sys_sequences')) return [{ affectedRows: 1 }];
      if (sql === 'SELECT LAST_INSERT_ID() AS v') return [[{ v: 7 }]];
      throw new Error(`未预期的 SQL：${sql}`);
    },
  };
  const reportNo = await nextSeq('YC', conn);
  assert.match(reportNo, /^YC\d{14}$/);
  assert.equal(reportNo.slice(-6), '000007');
});

test('已到达任务审批通过后按核准预测时间重算延期分钟', () => {
  assert.deepEqual(calculateApprovedTaskTiming({
    status: 'ARRIVED',
    predicted_arrive_time: '2026-11-15 18:00:00',
    arrive_time: '2026-11-16 12:30:00',
  }, 0.5), {
    approvedArriveTime: '2026-11-16 06:00:00',
    delayMinutes: 390,
  });
});

test('核准预测时间不早于实际到达时清空延期分钟', () => {
  assert.deepEqual(calculateApprovedTaskTiming({
    status: 'FINISHED',
    predicted_arrive_time: '2026-11-15 18:00:00',
    arrive_time: '2026-11-16 12:30:00',
  }, 1), {
    approvedArriveTime: '2026-11-16 18:00:00',
    delayMinutes: null,
  });
});

test('审批回传报文保留审批前后预测时间与审批信息', () => {
  assert.deepEqual(buildExceptionReviewPayload(exception, task), {
    reportNo: 'YC20261113000001',
    taskNo: 'FY202611130001',
    result: 'APPROVED',
    beforePredictedArriveTime: '2026-11-15 18:00:00',
    approvedArriveTime: '2026-11-16 12:00:00',
    reviewComment: '同意延期',
    reviewerName: '调度员',
    reviewTime: '2026-11-13 10:30:00',
  });
});

test('审批回传重试只校验报文与任务，不因到达后状态失败', () => {
  const record = { request_body: JSON.stringify(buildExceptionReviewPayload(exception, task)) };
  assert.deepEqual(simulateExceptionReviewOutcome(record, { task_no: task.task_no, status: 'ARRIVED' }), {
    success: true,
    message: '狮桥模拟接收成功',
  });
});

test('审批回传任务单号不一致时模拟失败', () => {
  const record = { request_body: JSON.stringify(buildExceptionReviewPayload(exception, task)) };
  const outcome = simulateExceptionReviewOutcome(record, { task_no: 'FY_OTHER' });
  assert.equal(outcome.success, false);
  assert.match(outcome.message, /任务单号不一致/);
});

test('首次审批生成一条成功外呼记录并保留请求响应', async () => {
  let captured;
  const conn = {
    query: async (sql, params) => {
      captured = { sql, params };
      return [{ insertId: 41 }];
    },
  };
  const result = await createExceptionReviewOutbound(conn, {
    exception,
    task,
    operator: { id: 3, name: '调度员' },
  });

  assert.equal(result.id, 41);
  assert.equal(result.status, 'SUCCESS');
  assert.equal(captured.params[0], EXCEPTION_REVIEW_PUSH_SQ);
  assert.equal(captured.params[1], exception.report_no);
  assert.equal(captured.params[2], EXCEPTION_REVIEW_PUSH_URL);
  assert.equal(captured.params[5], null);
  assert.equal(captured.params[6], 'SUCCESS');
  assert.equal(captured.params[7], null);
  assert.equal(captured.params[12], task.carrier_id);
  assert.match(captured.sql, /retry_count, max_retry_count/);
  assert.match(captured.sql, /0, 3/);
  assert.deepEqual(JSON.parse(captured.params[3]), buildExceptionReviewPayload(exception, task));
  assert.deepEqual(JSON.parse(captured.params[4]), { code: '00000', message: 'success' });
});
