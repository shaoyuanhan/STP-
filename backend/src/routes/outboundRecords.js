/**
 * 外呼记录详情与手动重试（系统日志统一列表走 /api/systemLogs）。
 * 人工重试只允许调用失败（自动次数已用完）的记录。
 */
const { Router } = require('express');
const { query } = require('../db');
const { wrap, ok, errParam, errState, errNotFound, errBiz, pageOf, pageData } = require('../helpers');
const { requireAuth } = require('../services/security');
const { loadAccess } = require('../services/access');
const { executeOutboundRetry, manualRetryAvailability } = require('../services/outboundRetry');

const router = Router();

function requireRecordPermission(permission) {
  return wrap(async (req, res, next) => {
    const access = await loadAccess(req.auth.sub);
    if (!access.permissions.includes(permission)) throw errBiz('当前角色没有系统日志查看权限');
    next();
  });
}

router.use(requireAuth(['ADMIN']));
router.use(requireRecordPermission('outboundRecords:view'));

function hasValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function inputOf(req) {
  const source = req.method === 'POST' ? (req.body || {}) : req.query;
  return {
    ...source,
    size: source.size ?? source.pageSize,
    biz_no: source.biz_no ?? source.bizNo,
    biz_type: source.biz_type ?? source.bizType,
    target_system: source.target_system ?? source.targetSystem,
    carrier_id: source.carrier_id ?? source.carrierId,
    start_time: source.start_time ?? source.startTime,
    end_time: source.end_time ?? source.endTime,
  };
}

function timeValue(value, endOfDay = false) {
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return `${text} ${endOfDay ? '23:59:59' : '00:00:00'}`;
  }
  return text;
}

function recordWhere(q) {
  const where = ['deleted = 0'];
  const params = [];
  const exactFilters = [
    ['biz_type', 'biz_type'],
    ['target_system', 'target_system'],
    ['status', 'status'],
  ];
  exactFilters.forEach(([queryKey, column]) => {
    if (hasValue(q[queryKey])) {
      where.push(`${column} = ?`);
      params.push(String(q[queryKey]).trim());
    }
  });
  if (hasValue(q.carrier_id)) {
    where.push('carrier_id = ?');
    params.push(Number(q.carrier_id));
  }
  if (hasValue(q.biz_no)) {
    where.push('biz_no LIKE ?');
    params.push(`%${String(q.biz_no).trim()}%`);
  }
  if (hasValue(q.keyword)) {
    where.push('(biz_no LIKE ? OR request_url LIKE ? OR last_error LIKE ?)');
    const keyword = `%${String(q.keyword).trim()}%`;
    params.push(keyword, keyword, keyword);
  }
  if (hasValue(q.start_time)) {
    where.push('create_at >= ?');
    params.push(timeValue(q.start_time));
  }
  if (hasValue(q.end_time)) {
    where.push('create_at <= ?');
    params.push(timeValue(q.end_time, true));
  }
  return { whereSql: `WHERE ${where.join(' AND ')}`, params };
}

function withCamelKeys(row) {
  const result = {};
  Object.entries(row).forEach(([key, value]) => {
    result[key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  });
  return result;
}

// enrich 必须在驼峰转换之前执行：can_retry / retry_disabled_reason 也要转成 canRetry / retryDisabledReason
function enrichRecord(row) {
  const gate = manualRetryAvailability(row);
  return {
    ...row,
    can_retry: gate.canRetry,
    retry_disabled_reason: gate.reason,
  };
}

async function listOutboundRecords(req, res) {
  const input = inputOf(req);
  const { page, size, offset } = pageOf(input);
  const { whereSql, params } = recordWhere(input);
  const direction = String(input.order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const totalRows = await query(`SELECT COUNT(*) AS n FROM outbound_retry_record ${whereSql}`, params);
  const rows = await query(
    `SELECT id, biz_type, biz_no, target_system, request_url, retry_count, max_retry_count,
            next_retry_time, status, last_error, create_id, create_name, create_at,
            update_id, update_name, update_at, carrier_id
     FROM outbound_retry_record
     ${whereSql}
     ORDER BY create_at ${direction}, id ${direction}
     LIMIT ? OFFSET ?`,
    [...params, size, offset]
  );
  ok(res, pageData(rows.map((row) => withCamelKeys(enrichRecord(row))), Number(totalRows[0].n), page, size));
}

async function getOutboundRecord(req, res) {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw errParam('记录 ID 不正确');
  const [row] = await query('SELECT * FROM outbound_retry_record WHERE deleted = 0 AND id = ?', [id]);
  if (!row) throw errNotFound('系统日志记录不存在');
  ok(res, withCamelKeys(enrichRecord(row)));
}

router.post('/:id/retry', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw errParam('记录 ID 不正确');
  const [record] = await query('SELECT * FROM outbound_retry_record WHERE deleted = 0 AND id = ?', [id]);
  if (!record) throw errNotFound('系统日志记录不存在');
  const gate = manualRetryAvailability(record);
  if (!gate.canRetry) throw errState(gate.reason);
  const result = await executeOutboundRetry(record, {
    id: Number(req.auth?.sub) || null,
    name: req.auth?.name || '系统管理员',
  }, { manual: true });
  if (!result.claimed) {
    throw errState('该记录刚被其他操作重试（可能为定时补偿已抢先执行），请刷新列表查看最新状态');
  }
  const { claimed, ...payload } = result;
  ok(res, payload);
}));

router.get('/', wrap(listOutboundRecords));
router.post('/queryPage', wrap(listOutboundRecords));
router.get('/:id', wrap(getOutboundRecord));

module.exports = router;
