/**
 * 外呼重试执行（outbound_retry_record）
 * 手动重试（管理页按钮）与定时补偿任务共用互斥保护，计数口径分治：
 *
 * 自动重试：retry_count 累加并受 max_retry_count 限制，失败顺延、达上限转 FAIL 终态；
 * 手动重试（manual）：仅在自动重试次数已达上限后开放；立即执行、不占用自动次数。
 *
 * 并发保护：in-flight 集合保证同一条记录同一时刻只有一路重试在执行（手动／定时互斥）；
 * 自动路径另以次数乐观锁（按读取时状态与次数条件更新）双重保险，认领失败方不调下游。
 */
const { query } = require('../db');
const {
  EXCEPTION_REVIEW_PUSH_SQ,
  simulateExceptionReviewOutcome,
} = require('./exceptionReviewOutbound');
const { ESIGN_CREATE_PUSH_CRM, postCrmEsign } = require('./esignCreate');
const { VDM_BIZ_TYPES, postVdmCallback } = require('./vdmOutbound');

const SQ_BIZ_TYPES = new Set(['TASK_PUSH_SQ', 'TASK_CANCEL_PUSH_SQ', 'TASK_ABNORMAL_END_PUSH_SQ']);
const RETRY_BACKOFF_MS = 5 * 60 * 1000;
const inFlight = new Set();

/** 人工重试是否开放：仅调用失败（自动次数已用完）可点；待重试、调用成功均不可。 */
function manualRetryAvailability(record) {
  const status = record.status || record.result_status || record.resultStatus;
  const retryCount = Number(record.retry_count ?? record.retryCount ?? 0);
  const maxRetryCount = Number(record.max_retry_count ?? record.maxRetryCount ?? 0);
  if (status === 'FAIL') {
    return { canRetry: true, reason: null };
  }
  if (status === 'SUCCESS') {
    return { canRetry: false, reason: '该记录已调用成功，无需重试' };
  }
  if (status === 'WAIT' && retryCount < maxRetryCount) {
    return {
      canRetry: false,
      reason: `该记录仍在自动重试中，当前 ${retryCount}/${maxRetryCount}，次数尚未用完`,
    };
  }
  return { canRetry: false, reason: '仅调用失败且自动重试次数已用完后可人工重试' };
}

// 演示环境无真实外呼链路，按业务状态确定性模拟目标系统响应：
// 推送狮桥类记录按任务当前状态判定，其余目标系统一律成功。
async function simulateOutcome(record) {
  if (record.biz_type === EXCEPTION_REVIEW_PUSH_SQ) {
    let body;
    try {
      body = JSON.parse(record.request_body || '{}');
    } catch (_) {
      return { success: false, message: '狮桥模拟返回业务错误：请求报文不是合法 JSON' };
    }
    if (!body.taskNo) {
      return { success: false, message: '狮桥模拟返回业务错误：任务单号不一致' };
    }
    const [task] = await query(
      'SELECT task_no FROM shipping_task WHERE task_no = ? AND deleted = 0 LIMIT 1',
      [body.taskNo],
    );
    return simulateExceptionReviewOutcome(record, task);
  }
  if (record.biz_type === ESIGN_CREATE_PUSH_CRM) {
    return postCrmEsign(record);
  }
  if (VDM_BIZ_TYPES.has(record.biz_type)) {
    return postVdmCallback(record);
  }
  if (!SQ_BIZ_TYPES.has(record.biz_type)) {
    return { success: true, message: '目标系统已正常响应' };
  }
  const [task] = await query(
    'SELECT status FROM shipping_task WHERE task_no = ? AND deleted = 0 LIMIT 1',
    [record.biz_no]
  );
  if (!task) return { success: false, message: '目标系统返回业务错误：发运任务不存在' };
  if (record.biz_type === 'TASK_PUSH_SQ' && task.status === 'CANCELLED') {
    return { success: false, message: '目标系统返回业务错误：发运任务已取消，不允许推送派单' };
  }
  if (record.biz_type === 'TASK_CANCEL_PUSH_SQ' && task.status !== 'CANCELLED') {
    return { success: false, message: '目标系统返回业务错误：发运任务未取消，不允许推送取消' };
  }
  if (record.biz_type === 'TASK_ABNORMAL_END_PUSH_SQ' && !['TERMINATING', 'ABNORMAL_END'].includes(task.status)) {
    return { success: false, message: '目标系统返回业务错误：发运任务未发起异常结束，不允许推送' };
  }
  return { success: true, message: '目标系统已正常响应' };
}

/**
 * 对单条外呼记录执行一次重试。
 * @param record outbound_retry_record 原始行（snake_case）
 * @param operator { id, name } 执行人；定时补偿传 { id: null, name: '定时补偿' }
 * @param options { manual } 手动重试传 true：立即执行，不占用自动次数、不顺延
 * @returns 认领失败返回 { claimed: false }；执行完成返回 { claimed: true, result_status, retry_count, message }
 */
async function executeOutboundRetry(record, operator, { manual = false } = {}) {
  const operatorId = operator?.id ?? null;
  const operatorName = operator?.name || 'STP 系统';
  const baseCount = Number(record.retry_count);

  // 执行期互斥：同一条记录同一时刻只有一路重试在执行（手动／定时互斥）
  if (inFlight.has(record.id)) return { claimed: false };
  inFlight.add(record.id);
  try {
    // 手动重试：立即按原报文重放，不占用自动重试次数、不推迟下次自动重试时间
    if (manual) {
      const outcome = await simulateOutcome(record);
      if (outcome.success) {
        await query(
          `UPDATE outbound_retry_record
           SET status = 'SUCCESS', next_retry_time = NULL, last_error = NULL,
               response_body = ?, update_id = ?, update_name = ?, update_at = NOW()
           WHERE id = ?`,
          [JSON.stringify({ code: '00000', message: 'success' }), operatorId, operatorName, record.id]
        );
        return {
          claimed: true,
          result_status: 'SUCCESS',
          retry_count: baseCount,
          message: `手动重试成功：${outcome.message}`,
        };
      }
      // 失败：保持原状态（待重试／调用失败）与自动补偿节奏，仅刷新最近错误与更新人
      await query(
        `UPDATE outbound_retry_record
         SET last_error = ?, update_id = ?, update_name = ?, update_at = NOW()
         WHERE id = ?`,
        [`手动重试失败：${outcome.message}`, operatorId, operatorName, record.id]
      );
      return {
        claimed: true,
        result_status: record.status,
        retry_count: baseCount,
        message: `手动重试失败：${outcome.message}。不占用自动重试次数，自动补偿按原计划继续`,
      };
    }

    // 自动重试：原子认领（仅当状态与次数仍与读取时一致才执行，并发下天然互斥），受最大次数限制
    const maxGuard = ' AND retry_count < max_retry_count';
    const claim = await query(
      `UPDATE outbound_retry_record
       SET retry_count = retry_count + 1, update_id = ?, update_name = ?, update_at = NOW()
       WHERE id = ? AND status IN ('WAIT', 'FAIL') AND retry_count = ?${maxGuard}`,
      [operatorId, operatorName, record.id, baseCount]
    );
    if (!claim || claim.affectedRows !== 1) return { claimed: false };

    const newCount = baseCount + 1;
    const outcome = await simulateOutcome(record);

    if (outcome.success) {
      await query(
        `UPDATE outbound_retry_record
         SET status = 'SUCCESS', next_retry_time = NULL, last_error = NULL,
             response_body = ?, update_at = NOW()
         WHERE id = ?`,
        [JSON.stringify({ code: '00000', message: 'success' }), record.id]
      );
      return {
        claimed: true,
        result_status: 'SUCCESS',
        retry_count: newCount,
        message: `第${newCount}次重试成功：${outcome.message}`,
      };
    }

    const failFinal = newCount >= Number(record.max_retry_count);
    const nextRetryAt = failFinal ? null : new Date(Date.now() + RETRY_BACKOFF_MS);
    await query(
      `UPDATE outbound_retry_record
       SET status = ?, next_retry_time = ?,
           last_error = ?, update_at = NOW()
       WHERE id = ?`,
      [failFinal ? 'FAIL' : 'WAIT', nextRetryAt, `第${newCount}次重试失败：${outcome.message}`, record.id]
    );
    return {
      claimed: true,
      result_status: failFinal ? 'FAIL' : 'WAIT',
      retry_count: newCount,
      message: failFinal
        ? `第${newCount}次重试失败：${outcome.message}。已达最大重试次数，停止自动重试；仍可手动重试兜底`
        : `第${newCount}次重试失败：${outcome.message}。将按下次重试时间继续补偿`,
    };
  } finally {
    inFlight.delete(record.id);
  }
}

module.exports = { executeOutboundRetry, manualRetryAvailability };
