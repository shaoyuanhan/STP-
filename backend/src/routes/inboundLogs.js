/**
 * 入站调用详情（系统日志统一列表走 /api/systemLogs，本路由只给详情抽屉）。
 * 与外呼记录共用 outboundRecords:view 权限码（同一菜单功能）。
 * 入站调用由上游发起，重试责任在上游侧，只提供查询与详情，不提供重试。
 */
const express = require('express');
const { query } = require('../db');
const { ok, wrap, errParam, errNotFound, errBiz } = require('../helpers');
const { requireAuth } = require('../services/security');
const { loadAccess } = require('../services/access');

const router = express.Router();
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

function withCamelKeys(row) {
  const result = {};
  Object.entries(row).forEach(([key, value]) => {
    result[key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  });
  return result;
}

const SOURCE_LABELS = { CRM: 'CRM', SHIQIAO: '狮桥 TMS', WMS: 'WMS' };
const BIZ_TYPE_LABELS = {
  TASK_RECEIVE: '发运任务下发', TASK_CANCEL: '发运任务取消', TASK_CANCEL_CHECK: '取消校验',
  ESIGN_SYNC: '电子签同步', RECEIPT_SYNC: '回单同步', DRIVER_SYNC: '司机信息同步',
  TRACKING_REPORT: '在途点位上报', DRIVER_ARRIVE: '司机到达上报', TASK_ACCEPT: '承运商接单上报',
  TASK_CANCEL_ACCEPT: '承运商取消接单上报', TASK_PICKUP: '提车上报', OUTBOUND_STATUS: '出库状态推送',
};

router.get('/', wrap(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const size = Math.min(100, Math.max(1, Number(req.query.size) || 20));
  const where = ['deleted = 0'];
  const params = [];

  if (req.query.bizNo) { where.push('biz_no LIKE ?'); params.push(`%${req.query.bizNo}%`); }
  if (req.query.sourceSystem && SOURCE_LABELS[req.query.sourceSystem]) {
    where.push('source_system = ?'); params.push(req.query.sourceSystem);
  }
  if (req.query.bizType && BIZ_TYPE_LABELS[req.query.bizType]) {
    where.push('biz_type = ?'); params.push(req.query.bizType);
  }
  if (req.query.resultStatus === 'SUCCESS' || req.query.resultStatus === 'FAIL') {
    where.push('result_status = ?'); params.push(req.query.resultStatus);
  }
  if (req.query.keyword) {
    where.push('(biz_no LIKE ? OR api_path LIKE ? OR error_message LIKE ?)');
    const kw = `%${req.query.keyword}%`;
    params.push(kw, kw, kw);
  }
  if (req.query.startTime) { where.push('create_at >= ?'); params.push(req.query.startTime); }
  if (req.query.endTime) { where.push('create_at < DATE_ADD(?, INTERVAL 1 SECOND)'); params.push(req.query.endTime); }

  const whereSql = `WHERE ${where.join(' AND ')}`;
  const [total] = await query(`SELECT COUNT(*) AS total FROM inbound_call_log ${whereSql}`, params);
  const orderBy = req.query.sort === 'createAsc' ? 'create_at ASC' : 'create_at DESC';
  const rows = await query(
    `SELECT * FROM inbound_call_log ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    [...params, size, (page - 1) * size]
  );
  ok(res, { total: total.total, list: rows.map(withCamelKeys).map((row) => ({
    ...row,
    sourceSystemLabel: SOURCE_LABELS[row.sourceSystem] || row.sourceSystem,
    bizTypeLabel: BIZ_TYPE_LABELS[row.bizType] || row.bizType,
    resultStatusLabel: row.resultStatus === 'SUCCESS' ? '处理成功' : '处理失败',
  })) });
}));

router.get('/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw errParam('记录 ID 不正确');
  const [row] = await query('SELECT * FROM inbound_call_log WHERE deleted = 0 AND id = ?', [id]);
  if (!row) throw errNotFound('系统日志记录不存在');
  const record = withCamelKeys(row);
  ok(res, {
    ...record,
    sourceSystemLabel: SOURCE_LABELS[record.sourceSystem] || record.sourceSystem,
    bizTypeLabel: BIZ_TYPE_LABELS[record.bizType] || record.bizType,
    resultStatusLabel: record.resultStatus === 'SUCCESS' ? '处理成功' : '处理失败',
  });
}));

module.exports = router;
