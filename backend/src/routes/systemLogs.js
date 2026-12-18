/**
 * 系统日志统一查询（外呼记录＋入站调用合并为单一列表）
 * 一个业务单号可检索两个方向的全部接口调用记录，供排查「这个单全链路发生了什么」。
 * 方向为筛选条件：OUTBOUND＝外呼（STP 发起，支持重试），INBOUND＝入站（上游发起，仅排查）。
 * 详情与重试沿用各自既有接口：/api/outboundRecords/:id、/api/inboundLogs/:id、/api/outboundRecords/:id/retry。
 */
const { Router } = require('express');
const { query } = require('../db');
const { wrap, ok, errBiz, errNotFound, pageOf, pageData } = require('../helpers');
const { requireAuth } = require('../services/security');
const { loadAccess } = require('../services/access');
const { manualRetryAvailability } = require('../services/outboundRetry');
const { ensureOperationLogTable } = require('../services/operationLogger');

const router = Router();
const permission = 'outboundRecords:view';

function requireRecordPermission() {
  return wrap(async (req, res, next) => {
    const access = await loadAccess(req.auth.sub);
    if (!access.permissions.includes(permission)) throw errBiz('当前角色没有系统日志查看权限');
    next();
  });
}

router.use(requireAuth(['ADMIN']));
router.use(requireRecordPermission());

const DIRECTION_LABELS = { OUTBOUND: '外呼', INBOUND: '入站', INTERNAL: '平台操作' };

const OUTBOUND_BIZ_TYPES = {
  TASK_PUSH_SQ: '发运任务推送狮桥',
  TASK_CANCEL_PUSH_SQ: '取消派单推送狮桥',
  EXCEPTION_REVIEW_PUSH_SQ: '异常审批结果推送狮桥',
  RECEIPT_PUSH_CRM: '回单推送CRM',
  OUTBOUND_PUSH_WMS: '出库推送WMS',
  ESIGN_CREATE_PUSH_CRM: '提车通知CRM创建电子签',
};
const INBOUND_BIZ_TYPES = {
  TASK_RECEIVE: '发运任务下发', TASK_CANCEL: '发运任务取消', TASK_CANCEL_CHECK: '取消校验',
  ESIGN_SYNC: '电子签同步', RECEIPT_SYNC: '回单同步', DRIVER_SYNC: '司机信息同步',
  TRACKING_REPORT: '在途点位上报', DRIVER_ARRIVE: '司机到达上报', TASK_ACCEPT: '承运商接单上报',
  TASK_CANCEL_ACCEPT: '承运商取消接单上报', TASK_PICKUP: '提车上报', TASK_EXCEPTION: '运输异常上报',
  TASK_FINISH: '司机完结上报',
  OUTBOUND_STATUS: '出库状态推送',
};
const INTERNAL_BIZ_TYPES = {
  MANUAL_TASK_CREATE: '手工创建发运任务',
  MANUAL_TASK_EDIT: '编辑手工任务',
  TASK_ROUTE_EDIT: '编辑起终点',
  MANUAL_TASK_CANCEL: '取消手工任务',
  TASK_DISPATCH: '派单',
  TASK_BATCH_DISPATCH: '批量派单',
  TASK_REASSIGN: '改派',
  TASK_CANCEL_DISPATCH: '取消派单',
  TASK_EXCEPTION_REVIEW: '异常审批',
  CARRIER_FREIGHT_RULE_SAVE: '承运商计费标准变更',
  DEFAULT_FREIGHT_RULE_SAVE: '默认计费标准变更',
  ACCOUNT_CREATE: '新增账号',
  ACCOUNT_UPDATE: '编辑账号',
  ROLE_CREATE: '新增角色',
  ROLE_UPDATE: '编辑角色',
  ROLE_PERMISSIONS: '配置角色功能权限',
  ROLE_DATA_SCOPE: '配置角色数据权限',
  CARRIER_CREATE: '新增承运商',
  CARRIER_UPDATE: '编辑承运商',
  CARRIER_STATUS: '启用/停用承运商',
  DRIVER_IMPORT: '导入司机',
  DRIVER_CREATE: '新增司机',
  DRIVER_UPDATE: '编辑司机',
  DRIVER_STATUS: '启用/停用司机',
  PICKUP_POINT_CREATE: '新增发运地点',
  PICKUP_POINT_UPDATE: '编辑发运地点',
  PICKUP_POINT_DELETE: '删除发运地点',
  FREIGHT_ADJUST: '修改运费',
  FREIGHT_RECONCILE: '确认对账',
};
const BIZ_TYPE_LABELS = { ...OUTBOUND_BIZ_TYPES, ...INBOUND_BIZ_TYPES, ...INTERNAL_BIZ_TYPES };

const SYSTEM_LABELS = { STP: 'STP', CRM: 'CRM', SQ: '狮桥 TMS', SHIQIAO: '狮桥 TMS', WMS: 'WMS' };
const FILTER_SYSTEMS = new Set(['STP', 'CRM', 'SHIQIAO', 'WMS']);
const OUTBOUND_RESULT_LABELS = { WAIT: '待重试', SUCCESS: '调用成功', FAIL: '调用失败' };
const INBOUND_RESULT_LABELS = { SUCCESS: '处理成功', FAIL: '处理失败' };
const INTERNAL_RESULT_LABELS = { SUCCESS: '操作成功', FAIL: '操作失败' };

function normalizeSystem(value) {
  const code = String(value).trim().toUpperCase();
  return code === 'SQ' ? 'SHIQIAO' : code;
}

function systemLabel(code) {
  return SYSTEM_LABELS[code] || code || '-';
}

function hasValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function timeValue(value, endOfDay = false) {
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return `${text} ${endOfDay ? '23:59:59' : '00:00:00'}`;
  }
  return text;
}

function inputOf(req) {
  const source = req.method === 'POST' ? (req.body || {}) : req.query;
  return {
    ...source,
    biz_no: source.biz_no ?? source.bizNo,
    biz_type: source.biz_type ?? source.bizType,
    source_system: source.source_system ?? source.sourceSystem,
    target_system: source.target_system ?? source.targetSystem,
    start_time: source.start_time ?? source.startTime,
    end_time: source.end_time ?? source.endTime,
  };
}

/** 外呼侧筛选条件（作用于 outbound_retry_record） */
function outboundWhere(q) {
  const where = ['deleted = 0'];
  const params = [];
  if (hasValue(q.biz_no)) { where.push('biz_no LIKE ?'); params.push(`%${String(q.biz_no).trim()}%`); }
  if (hasValue(q.biz_type)) { where.push('biz_type = ?'); params.push(String(q.biz_type).trim()); }
  if (hasValue(q.source_system)) {
    const sourceSystem = normalizeSystem(q.source_system);
    if (!FILTER_SYSTEMS.has(sourceSystem) || sourceSystem !== 'STP') where.push('1 = 0');
  }
  if (hasValue(q.target_system)) {
    const targetSystem = normalizeSystem(q.target_system);
    if (!FILTER_SYSTEMS.has(targetSystem) || targetSystem === 'STP') {
      where.push('1 = 0');
    } else if (targetSystem === 'SHIQIAO') {
      where.push('target_system = ?');
      params.push('SQ');
    } else {
      where.push('target_system = ?');
      params.push(targetSystem);
    }
  }
  if (hasValue(q.result)) { where.push('status = ?'); params.push(String(q.result).trim()); }
  if (hasValue(q.keyword)) {
    where.push('(biz_no LIKE ? OR request_url LIKE ? OR last_error LIKE ?)');
    const kw = `%${String(q.keyword).trim()}%`;
    params.push(kw, kw, kw);
  }
  if (hasValue(q.start_time)) { where.push('create_at >= ?'); params.push(timeValue(q.start_time)); }
  if (hasValue(q.end_time)) { where.push('create_at <= ?'); params.push(timeValue(q.end_time, true)); }
  return { whereSql: where.join(' AND '), params };
}

/** 入站侧筛选条件（作用于 inbound_call_log） */
function inboundWhere(q) {
  const where = ['deleted = 0'];
  const params = [];
  if (hasValue(q.biz_no)) { where.push('biz_no LIKE ?'); params.push(`%${String(q.biz_no).trim()}%`); }
  if (hasValue(q.biz_type)) { where.push('biz_type = ?'); params.push(String(q.biz_type).trim()); }
  if (hasValue(q.source_system)) {
    const sourceSystem = normalizeSystem(q.source_system);
    if (!FILTER_SYSTEMS.has(sourceSystem) || sourceSystem === 'STP') {
      where.push('1 = 0');
    } else {
      where.push('source_system = ?');
      params.push(sourceSystem);
    }
  }
  if (hasValue(q.target_system)) {
    const targetSystem = normalizeSystem(q.target_system);
    if (!FILTER_SYSTEMS.has(targetSystem) || targetSystem !== 'STP') where.push('1 = 0');
  }
  if (hasValue(q.result)) { where.push('result_status = ?'); params.push(String(q.result).trim()); }
  if (hasValue(q.keyword)) {
    where.push('(biz_no LIKE ? OR api_path LIKE ? OR error_message LIKE ?)');
    const kw = `%${String(q.keyword).trim()}%`;
    params.push(kw, kw, kw);
  }
  if (hasValue(q.start_time)) { where.push('create_at >= ?'); params.push(timeValue(q.start_time)); }
  if (hasValue(q.end_time)) { where.push('create_at <= ?'); params.push(timeValue(q.end_time, true)); }
  return { whereSql: where.join(' AND '), params };
}

/** 平台操作侧筛选条件（作用于 operation_log） */
function operationWhere(q) {
  const where = ['deleted = 0'];
  const params = [];
  if (hasValue(q.biz_no)) { where.push('biz_no LIKE ?'); params.push(`%${String(q.biz_no).trim()}%`); }
  if (hasValue(q.biz_type)) { where.push('biz_type = ?'); params.push(String(q.biz_type).trim()); }
  if (hasValue(q.source_system)) {
    const sourceSystem = normalizeSystem(q.source_system);
    if (!FILTER_SYSTEMS.has(sourceSystem) || sourceSystem !== 'STP') where.push('1 = 0');
  }
  if (hasValue(q.target_system)) {
    const targetSystem = normalizeSystem(q.target_system);
    if (!FILTER_SYSTEMS.has(targetSystem) || targetSystem !== 'STP') where.push('1 = 0');
  }
  if (hasValue(q.result)) { where.push('result_status = ?'); params.push(String(q.result).trim()); }
  if (hasValue(q.keyword)) {
    where.push('(biz_no LIKE ? OR biz_name LIKE ? OR operator LIKE ? OR error_message LIKE ?)');
    const kw = `%${String(q.keyword).trim()}%`;
    params.push(kw, kw, kw, kw);
  }
  if (hasValue(q.start_time)) { where.push('create_at >= ?'); params.push(timeValue(q.start_time)); }
  if (hasValue(q.end_time)) { where.push('create_at <= ?'); params.push(timeValue(q.end_time, true)); }
  return { whereSql: where.join(' AND '), params };
}

/** 合并三侧子查询；direction 指定时只取对应一侧 */
function unionSql(q) {
  const direction = String(q.direction || '').toUpperCase();
  const parts = [];
  if (!direction || direction === 'OUTBOUND') {
    const f = outboundWhere(q);
    parts.push({
      sql: `SELECT id, 'OUTBOUND' AS direction, biz_type, biz_no,
                   'STP' AS source_system, target_system,
                   status AS result_status, last_error AS error_text, create_at,
                   retry_count, max_retry_count, next_retry_time, request_url, create_name,
                   NULL AS api_path, NULL AS api_name, NULL AS duration, NULL AS source_ip
            FROM outbound_retry_record WHERE ${f.whereSql}`,
      params: f.params,
    });
  }
  if (!direction || direction === 'INBOUND') {
    const f = inboundWhere(q);
    parts.push({
      sql: `SELECT id, 'INBOUND' AS direction, biz_type, biz_no,
                   source_system, 'STP' AS target_system,
                   result_status, error_message AS error_text, create_at,
                   NULL AS retry_count, NULL AS max_retry_count, NULL AS next_retry_time,
                   NULL AS request_url, NULL AS create_name,
                   api_path, api_name, duration, source_ip
            FROM inbound_call_log WHERE ${f.whereSql}`,
      params: f.params,
    });
  }
  if (!direction || direction === 'INTERNAL') {
    const f = operationWhere(q);
    parts.push({
      sql: `SELECT id, 'INTERNAL' AS direction, biz_type, biz_no,
                   'STP' AS source_system, 'STP' AS target_system,
                   result_status, error_message AS error_text, create_at,
                   NULL AS retry_count, NULL AS max_retry_count, NULL AS next_retry_time,
                   NULL AS request_url, operator AS create_name,
                   NULL AS api_path, biz_name AS api_name, duration, source_ip
            FROM operation_log WHERE ${f.whereSql}`,
      params: f.params,
    });
  }
  if (!parts.length) throw errBiz('方向参数不正确');
  const body = parts.map((p) => `(${p.sql})`).join(' UNION ALL ');
  return {
    sql: body,
    params: parts.flatMap((p) => p.params),
  };
}

function withCamelKeys(row) {
  const result = {};
  Object.entries(row).forEach(([key, value]) => {
    result[key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  });
  return result;
}

function decorate(row) {
  const record = withCamelKeys(row);
  const outbound = record.direction === 'OUTBOUND';
  if (outbound) {
    const gate = manualRetryAvailability({
      status: record.resultStatus,
      retry_count: record.retryCount,
      max_retry_count: record.maxRetryCount,
    });
    record.canRetry = gate.canRetry;
    record.retryDisabledReason = gate.reason;
  } else if (record.direction === 'INTERNAL') {
    record.canRetry = false;
    record.retryDisabledReason = '平台内部操作记录仅用于全链路追踪，不支持重放';
  } else {
    record.canRetry = false;
    record.retryDisabledReason = '入站调用由来源系统发起，重试责任在来源系统，STP 侧不重放报文';
  }
  record.directionLabel = DIRECTION_LABELS[record.direction] || record.direction;
  record.bizTypeLabel = BIZ_TYPE_LABELS[record.bizType] || record.bizType;
  record.taskTypeLabel = record.taskType
    ? (record.taskType === 'TRIAL' ? '试用车' : record.taskType === 'VALIDATION' ? '验证车' : '整车销售')
    : null;
  record.sourceSystemLabel = systemLabel(record.sourceSystem);
  record.targetSystemLabel = systemLabel(record.targetSystem);
  record.resultStatusLabel = outbound
    ? (OUTBOUND_RESULT_LABELS[record.resultStatus] || record.resultStatus)
    : record.direction === 'INTERNAL'
      ? (INTERNAL_RESULT_LABELS[record.resultStatus] || record.resultStatus)
      : (INBOUND_RESULT_LABELS[record.resultStatus] || record.resultStatus);
  return record;
}

async function listSystemLogs(req, res) {
  await ensureOperationLogTable();
  const input = inputOf(req);
  const { page, size, offset } = pageOf(input);
  const { sql, params } = unionSql(input);
  const direction = String(input.order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const totalRows = await query(`SELECT COUNT(*) AS n FROM (${sql}) AS t`, params);
  const rows = await query(
    `SELECT u.*, t.task_type AS task_type, v.vin AS vin
     FROM (${sql}) AS u
     LEFT JOIN shipping_task t
       ON t.deleted = 0
      AND (t.task_no = u.biz_no OR t.apply_no = u.biz_no OR t.order_no = u.biz_no OR t.transport_no = u.biz_no)
     LEFT JOIN shipping_task_vehicle v ON v.task_id = t.id AND v.deleted = 0
     ORDER BY u.create_at ${direction}, u.id ${direction} LIMIT ? OFFSET ?`,
    [...params, size, offset]
  );
  ok(res, pageData(rows.map(decorate), Number(totalRows[0].n), page, size));
}

router.get('/', wrap(listSystemLogs));
router.post('/queryPage', wrap(listSystemLogs));

/** 平台操作日志详情 */
router.get('/operations/:id', wrap(async (req, res) => {
  await ensureOperationLogTable();
  const id = Number(req.params.id);
  const [row] = await query('SELECT * FROM operation_log WHERE deleted = 0 AND id = ?', [id]);
  if (!row) throw errNotFound('平台操作日志不存在');
  const record = withCamelKeys(row);
  record.direction = 'INTERNAL';
  record.directionLabel = DIRECTION_LABELS.INTERNAL;
  record.bizTypeLabel = BIZ_TYPE_LABELS[record.bizType] || record.bizName || record.bizType;
  record.resultStatusLabel = INTERNAL_RESULT_LABELS[record.resultStatus] || record.resultStatus;
  ok(res, record);
}));

module.exports = router;
