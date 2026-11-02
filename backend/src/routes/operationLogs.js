const crypto = require('crypto');
const { Router } = require('express');
const { query } = require('../db');
const { wrap, ok, errParam, errDup, errState, errNotFound, errBiz, pageOf, pageData } = require('../helpers');
const { recordOperation, retryOutcomeOf } = require('../services/operationLogger');
const { requireAuth } = require('../services/security');
const { loadAccess } = require('../services/access');

const router = Router();
const carrierRouter = Router();
const retryingLogs = new Set();
const retryableHttpStatuses = new Set([408, 429, 500, 502, 503, 504]);
const terminalRetryStatuses = new Set(['RETRY_SUCCESS', 'RETRY_EXISTING']);

function requireLogPermission(permission) {
  return wrap(async (req, res, next) => {
    const access = await loadAccess(req.auth.sub);
    if (!access.permissions.includes(permission)) throw errBiz('当前角色没有日志查看权限');
    req.operationLogAccess = access;
    next();
  });
}

router.use(requireAuth(['ADMIN']));
router.use(requireLogPermission('operationLogs:view'));
carrierRouter.use(requireAuth(['CARRIER']));
carrierRouter.use(requireLogPermission('portal.operationLogs:view'));

function hasValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function parseJson(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function timeValue(value, endOfDay = false) {
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return `${text} ${endOfDay ? '23:59:59' : '00:00:00'}`;
  }
  return text;
}

function operationLogInput(req) {
  const source = req.method === 'POST' ? (req.body || {}) : req.query;
  return {
    ...source,
    size: source.size ?? source.pageSize,
    trace_id: source.trace_id ?? source.traceId,
    operation_type: source.operation_type ?? source.operationType,
    source_system: source.source_system ?? source.sourceSystem,
    target_system: source.target_system ?? source.targetSystem,
    api_name: source.api_name ?? source.apiName,
    business_type: source.business_type ?? source.businessType,
    business_id: source.business_id ?? source.businessId,
    operator_id: source.operator_id ?? source.operatorId,
    operator_name: source.operator_name ?? source.operatorName,
    start_time: source.start_time ?? source.startTime,
    end_time: source.end_time ?? source.endTime,
    result_status: source.result_status ?? source.resultStatus,
  };
}

function appendOperationLogScope(where, params, access, accountId) {
  if (!access || access.roleKind !== 'CARRIER') return;
  const carrierIds = Array.isArray(access.carriers)
    ? access.carriers.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : [];
  if (!carrierIds.length) {
    where.push('1 = 0');
    return;
  }
  const placeholders = carrierIds.map(() => '?').join(',');
  const conditions = [];
  if (Number(accountId) > 0) {
    conditions.push('sys_operation_log.operator_id = ?');
    params.push(Number(accountId));
  }
  conditions.push(`(business_type = 'CARRIER' AND business_id IN (${placeholders}))`);
  params.push(...carrierIds);
  conditions.push(`(business_type = 'DRIVER' AND EXISTS (
    SELECT 1 FROM driver scope_driver
    WHERE scope_driver.deleted = 0
      AND scope_driver.id = CAST(sys_operation_log.business_id AS UNSIGNED)
      AND scope_driver.carrier_id IN (${placeholders})
  ))`);
  params.push(...carrierIds);
  conditions.push(`(business_type = 'SHIPPING_TASK' AND EXISTS (
    SELECT 1 FROM shipping_task scope_task
    WHERE scope_task.deleted = 0
      AND scope_task.carrier_id IN (${placeholders})
      AND (
        scope_task.id = CAST(sys_operation_log.business_id AS UNSIGNED)
        OR scope_task.task_no = sys_operation_log.business_id
        OR scope_task.apply_no = sys_operation_log.business_id
        OR scope_task.order_no = sys_operation_log.business_id
      )
  ))`);
  params.push(...carrierIds);
  conditions.push(`(business_type = 'ACCOUNT' AND EXISTS (
    SELECT 1 FROM sys_account scope_account
    WHERE scope_account.deleted = 0
      AND scope_account.id = CAST(sys_operation_log.business_id AS UNSIGNED)
      AND scope_account.carrier_id IN (${placeholders})
  ))`);
  params.push(...carrierIds);
  where.push(`(${conditions.join(' OR ')})`);
}

async function operationLogWhere(q, access, accountId) {
  const where = ['deleted = 0', "business_type <> 'AUTH'"];
  const params = [];
  appendOperationLogScope(where, params, access, accountId);
  const exactFilters = [
    ['trace_id', 'trace_id'],
    ['operation_type', 'operation_type'],
    ['source_system', 'source_system'],
    ['target_system', 'target_system'],
    ['business_type', 'business_type'],
    ['operator_id', 'operator_id'],
    ['result_status', 'result_status'],
  ];
  exactFilters.forEach(([queryKey, column]) => {
    if (hasValue(q[queryKey])) {
      where.push(`${column} = ?`);
      params.push(String(q[queryKey]).trim());
    }
  });
  if (hasValue(q.api_name)) {
    where.push('api_name LIKE ?');
    params.push(`%${String(q.api_name).trim()}%`);
  }
  if (hasValue(q.business_id_exact)) {
    where.push('business_id = ?');
    params.push(String(q.business_id_exact).trim());
  } else if (hasValue(q.business_id)) {
    const businessNo = String(q.business_id).trim();
    const keyword = `%${businessNo}%`;
    const conditions = [
      'business_id LIKE ?',
      "JSON_UNQUOTE(JSON_EXTRACT(extra, '$.business_no')) LIKE ?",
    ];
    params.push(keyword, keyword);
    if (!hasValue(q.business_type) || q.business_type === 'SHIPPING_TASK') {
      const tasks = await query(
        `SELECT id FROM shipping_task
         WHERE deleted = 0 AND (task_no LIKE ? OR apply_no LIKE ? OR order_no LIKE ?)
         LIMIT 500`,
        [keyword, keyword, keyword]
      );
      if (tasks.length) {
        conditions.push(`(business_type = 'SHIPPING_TASK' AND business_id IN (${tasks.map(() => '?').join(',')}))`);
        tasks.forEach((task) => params.push(String(task.id)));
      }
    }
    where.push(`(${conditions.join(' OR ')})`);
  }
  if (hasValue(q.operator_name)) {
    where.push('operator_name LIKE ?');
    params.push(`%${String(q.operator_name).trim()}%`);
  }
  if (hasValue(q.keyword)) {
    where.push('(operation_desc LIKE ? OR api_name LIKE ? OR request_url LIKE ? OR error_message LIKE ? OR remark LIKE ?)');
    const keyword = `%${String(q.keyword).trim()}%`;
    params.push(keyword, keyword, keyword, keyword, keyword);
  }
  if (hasValue(q.start_time)) {
    where.push('operator_time >= ?');
    params.push(timeValue(q.start_time));
  }
  if (hasValue(q.end_time)) {
    where.push('operator_time <= ?');
    params.push(timeValue(q.end_time, true));
  }
  return { whereSql: `WHERE ${where.join(' AND ')}`, params };
}

function withCamelKeys(row) {
  const result = { ...row };
  Object.entries(row).forEach(([key, value]) => {
    result[key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  });
  return result;
}

async function attachBusinessNumbers(rows) {
  const result = rows.map((row) => {
    let businessNo = null;
    try {
      businessNo = row.extra ? JSON.parse(row.extra).business_no : null;
    } catch {
      businessNo = null;
    }
    return { ...row, business_no: businessNo || row.business_id };
  });
  const taskIds = result
    .filter((row) => row.business_type === 'SHIPPING_TASK' && /^\d+$/.test(String(row.business_id || '')))
    .map((row) => Number(row.business_id));
  if (!taskIds.length) return result;
  const uniqueIds = [...new Set(taskIds)];
  const tasks = await query(
    `SELECT id, task_no, apply_no, order_no FROM shipping_task
     WHERE deleted = 0 AND id IN (${uniqueIds.map(() => '?').join(',')})`,
    uniqueIds
  );
  const taskMap = new Map(tasks.map((task) => [String(task.id), task]));
  result.forEach((row) => {
    const task = taskMap.get(String(row.business_id));
    if (task) row.business_no = task.task_no || task.apply_no || task.order_no || row.business_no;
  });
  return result;
}

function retryEligibility(log) {
  const extra = parseJson(log.extra) || {};
  if (extra.retry_of) {
    return { canRetry: false, reason: '重试日志不能再次发起，请从原失败日志操作' };
  }
  if (log.result_status !== 'FAIL') {
    return { canRetry: false, reason: '仅失败日志可以重新发起' };
  }
  if (log.request_method !== 'POST' || !/^\/api\/external\//.test(log.request_url || '')) {
    return { canRetry: false, reason: '仅外部接口的失败日志可以重新发起' };
  }
  if (String(log.request_params || '').includes('"******"')) {
    return { canRetry: false, reason: '原始入参包含已脱敏字段，无法安全重新发起' };
  }
  const statusValue = extra.http_status;
  if (statusValue === undefined || statusValue === null || statusValue === '') {
    return { canRetry: false, reason: '原日志未记录 HTTP 状态，无法判断是否为可重试的临时故障' };
  }
  const httpStatus = Number(statusValue);
  if (httpStatus === 0 || retryableHttpStatuses.has(httpStatus)) {
    return { canRetry: true, reason: null };
  }
  if (httpStatus === 400) {
    return { canRetry: false, reason: '入参校验失败，请由来源系统修正后重新推送' };
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return { canRetry: false, reason: '鉴权或权限错误，请先修正接口配置后由来源系统重新推送' };
  }
  return { canRetry: false, reason: '当前错误不属于可自动恢复的临时故障，请处理后由来源系统重新推送' };
}

function retryAttemptOutcome(attempt) {
  const outcome = (parseJson(attempt.extra) || {}).retry_outcome;
  if (['PROCESSED', 'EXISTING', 'FAILED'].includes(outcome)) return outcome;
  return attempt.result_status === 'SUCCESS' ? 'PROCESSED' : 'FAILED';
}

async function attachRetryState(rows) {
  if (!rows.length) return rows;
  const rootIds = rows
    .filter((row) => !(parseJson(row.extra) || {}).retry_of)
    .map((row) => String(row.id));
  const attemptsByRoot = new Map();
  if (rootIds.length) {
    const attempts = await query(
      `SELECT id, operator_time, result_status, extra FROM sys_operation_log
       WHERE deleted = 0
         AND JSON_UNQUOTE(JSON_EXTRACT(extra, '$.retry_of')) IN (${rootIds.map(() => '?').join(',')})
       ORDER BY operator_time ASC, id ASC`,
      rootIds
    );
    attempts.forEach((attempt) => {
      const rootId = String((parseJson(attempt.extra) || {}).retry_of);
      if (!attemptsByRoot.has(rootId)) attemptsByRoot.set(rootId, []);
      attemptsByRoot.get(rootId).push(attempt);
    });
  }
  return rows.map((row) => {
    const extra = parseJson(row.extra) || {};
    const retryOf = Number(extra.retry_of) || null;
    const eligibility = retryEligibility(row);
    const base = {
      ...row,
      retry_of: retryOf,
      retry_outcome: extra.retry_outcome || null,
      retry_status: null,
      retry_count: 0,
      last_retry_time: null,
      last_retry_log_id: null,
      can_retry: eligibility.canRetry,
      retry_disabled_reason: eligibility.reason,
    };
    if (retryOf) {
      return { ...base, retry_status: 'RETRY_ATTEMPT' };
    }
    if (row.result_status !== 'FAIL' || row.request_method !== 'POST' || !/^\/api\/external\//.test(row.request_url || '')) {
      return base;
    }
    const attempts = attemptsByRoot.get(String(row.id)) || [];
    const latest = attempts[attempts.length - 1] || null;
    const terminal = [...attempts].reverse().find((attempt) => ['PROCESSED', 'EXISTING'].includes(retryAttemptOutcome(attempt)));
    let retryStatus = retryingLogs.has(Number(row.id)) ? 'RETRYING' : 'NOT_RETRIED';
    if (retryStatus !== 'RETRYING' && terminal) {
      retryStatus = retryAttemptOutcome(terminal) === 'EXISTING' ? 'RETRY_EXISTING' : 'RETRY_SUCCESS';
    } else if (retryStatus !== 'RETRYING' && latest) {
      retryStatus = 'RETRY_FAILED';
    }
    let canRetry = eligibility.canRetry;
    let disabledReason = eligibility.reason;
    if (retryStatus === 'RETRYING') {
      canRetry = false;
      disabledReason = '该日志正在重新发起，请稍后查看结果';
    } else if (terminalRetryStatuses.has(retryStatus)) {
      canRetry = false;
      disabledReason = retryStatus === 'RETRY_EXISTING'
        ? '业务数据已存在，未重复创建，无需重新发起'
        : '原失败请求已重新处理成功，无需再次发起';
    }
    return {
      ...base,
      retry_status: retryStatus,
      retry_count: attempts.length,
      last_retry_time: latest ? latest.operator_time : null,
      last_retry_log_id: latest ? latest.id : null,
      can_retry: canRetry,
      retry_disabled_reason: disabledReason,
    };
  });
}

async function enrichOperationLogs(rows, access) {
  const enriched = await attachRetryState(await attachBusinessNumbers(rows));
  if (access?.roleKind !== 'CARRIER') return enriched;
  return enriched.map((row) => ({
    ...row,
    can_retry: false,
    retry_disabled_reason: row.can_retry ? '仅平台管理员可以重新发起' : row.retry_disabled_reason,
  }));
}

async function listOperationLogs(req, res) {
  const input = operationLogInput(req);
  const { page, size, offset } = pageOf(input);
  const { whereSql, params } = await operationLogWhere(input, req.operationLogAccess, req.auth?.sub);
  const direction = String(input.order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const totalRows = await query(`SELECT COUNT(*) AS n FROM sys_operation_log ${whereSql}`, params);
  const list = await query(
    `SELECT * FROM sys_operation_log
     ${whereSql}
     ORDER BY operator_time ${direction}, id ${direction}
     LIMIT ? OFFSET ?`,
    [...params, size, offset]
  );
  const enriched = await enrichOperationLogs(list, req.operationLogAccess);
  ok(res, pageData(enriched.map(withCamelKeys), Number(totalRows[0].n), page, size));
}

async function listOperationOperators(req, res) {
  const { whereSql, params } = await operationLogWhere({}, req.operationLogAccess, req.auth?.sub);
  const rows = await query(
    `SELECT operator_id, operator_name, COUNT(*) AS operation_count, MAX(operator_time) AS last_operation_time
     FROM sys_operation_log
     ${whereSql}
       AND operator_name IS NOT NULL AND operator_name <> ''
     GROUP BY operator_id, operator_name
     ORDER BY last_operation_time DESC
     LIMIT 500`,
    params
  );
  ok(res, rows.map(withCamelKeys));
}

async function getOperationLog(req, res) {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw errParam('日志 ID 不正确');
  const { whereSql, params } = await operationLogWhere({}, req.operationLogAccess, req.auth?.sub);
  const [row] = await query(`SELECT * FROM sys_operation_log ${whereSql} AND id = ?`, [...params, id]);
  if (!row) throw errNotFound('操作日志不存在');
  const [enriched] = await enrichOperationLogs([row], req.operationLogAccess);
  ok(res, withCamelKeys(enriched));
}

function registerReadRoutes(target) {
  target.get('/', wrap(listOperationLogs));
  target.post('/queryPage', wrap(listOperationLogs));
  target.get('/operators', wrap(listOperationOperators));
  target.get('/:id', wrap(getOperationLog));
}

registerReadRoutes(router);
registerReadRoutes(carrierRouter);

router.post('/:id/retry', requireAuth(['ADMIN']), wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw errParam('日志ID不正确');
  const rows = await query('SELECT * FROM sys_operation_log WHERE id = ?', [id]);
  if (!rows.length) throw errNotFound('操作日志不存在');
  const log = rows[0];
  const [retryState] = await attachRetryState([log]);
  if (retryState.retry_status === 'RETRYING') throw errDup('该日志正在重新发起，请稍后查看结果');
  if (!retryState.can_retry) throw errState(retryState.retry_disabled_reason || '当前日志不允许重新发起');

  retryingLogs.add(id);
  const startedAt = Date.now();
  const traceId = crypto.randomUUID();
  try {
    const saved = parseJson(log.request_params) || {};
    const queryParams = saved.query && typeof saved.query === 'object' && !Array.isArray(saved.query)
      ? saved.query
      : {};
    const body = saved.body ?? {};
    if (typeof body !== 'object' || body === null) throw errState('原始入参格式不支持重新发起');

    const base = new URL(`http://127.0.0.1:${req.socket.localPort || process.env.PORT || 3000}`);
    const target = new URL(log.request_url, base);
    if (target.origin !== base.origin || !target.pathname.startsWith('/api/external/')) {
      throw errState('原请求地址不允许重新发起');
    }
    Object.entries(queryParams).forEach(([key, value]) => {
      if (value === undefined || value === null) return;
      target.searchParams.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    });

    let replayResponse;
    try {
      replayResponse = await fetch(target, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: req.headers.authorization,
          'x-trace-id': traceId,
          'x-stp-retry-of': String(id),
          'x-stp-retry-by': String(req.auth.sub),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '网络连接异常';
      const originalExtra = parseJson(log.extra) || {};
      await recordOperation({
        trace_id: traceId,
        operation_type: log.operation_type,
        business_type: log.business_type,
        business_id: log.business_id,
        business_no: originalExtra.business_no || null,
        operation_desc: log.operation_desc,
        source_system: log.source_system,
        target_system: log.target_system,
        api_name: log.api_name,
        operator_id: Number(req.auth.sub) || null,
        operator_name: req.auth.name || '系统管理员',
        operator_ip: req.ip,
        operator_time: new Date(startedAt),
        request_url: log.request_url,
        request_method: log.request_method,
        request_params: { query: queryParams, body },
        result_status: 'FAIL',
        error_message: `重新发起连接失败：${message}`,
        duration: Date.now() - startedAt,
        extra: {
          http_status: 0,
          business_no: originalExtra.business_no || null,
          retry_of: id,
          retry_outcome: 'FAILED',
          retry_by: String(req.auth.sub),
        },
        remark: `由操作日志 #${id} 重新发起`,
      });
      return ok(res, {
        result_status: 'FAIL',
        retry_outcome: 'FAILED',
        message: `重新发起连接失败：${message}`,
        trace_id: traceId,
      });
    }

    const payload = await replayResponse.json().catch(() => null);
    const success = replayResponse.ok && payload?.code === '00000';
    const retryOutcome = success ? retryOutcomeOf(payload) : 'FAILED';
    const message = retryOutcome === 'EXISTING'
      ? '请求已重新发起，业务数据已存在，未重复创建'
      : payload?.message || (success ? '重新发起并处理成功' : `重新发起失败（HTTP ${replayResponse.status}）`);
    return ok(res, {
      result_status: success ? 'SUCCESS' : 'FAIL',
      retry_outcome: retryOutcome,
      message,
      trace_id: traceId,
    });
  } finally {
    retryingLogs.delete(id);
  }
}));

module.exports = router;
module.exports.carrierRouter = carrierRouter;
module.exports.recordOperation = recordOperation;
