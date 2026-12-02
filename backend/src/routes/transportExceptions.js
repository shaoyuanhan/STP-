const { Router } = require('express');
const { query, withTransaction } = require('../db');
const {
  wrap, ok, errParam, errBiz, errState, errNotFound,
  pageOf, pageData, queryOf, cutStr,
} = require('../helpers');
const { requireAuth } = require('../services/security');
const { loadAccess, applyTaskScope } = require('../services/access');
const { createExceptionReviewOutbound } = require('../services/exceptionReviewOutbound');
const { delayMinutes } = require('../services/taskEstimate');
const { logRequestOperation } = require('../services/operationLogger');

const router = Router();
router.use(requireAuth(['ADMIN']));
const REVIEW_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'];
const QUERY_ALIASES = {
  taskNo: 'task_no',
  applyNo: 'apply_no',
  carrierId: 'carrier_id',
  exceptionType: 'exception_type',
  reportStart: 'report_start',
  reportEnd: 'report_end',
};

async function accessOf(req) {
  return loadAccess(req.auth.sub);
}

function assertPermission(access, permission) {
  if (!access || !access.permissions.includes(permission)) {
    throw errBiz(permission === 'exceptions:review' ? '当前角色没有异常审批权限' : '当前角色没有异常查看权限');
  }
}

function assertTaskScope(access, task) {
  if (!access || access.carriers === 'ALL') return;
  const carrierId = Number(task.carrier_id);
  if (!carrierId || !access.carriers.includes(carrierId)) {
    throw errBiz('无权处理该承运商范围内的异常');
  }
}

function hasValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function normalizeDateTime(value, label) {
  const text = String(value || '').trim().replace('T', ' ');
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) throw errParam(`${label}格式应为 YYYY-MM-DD HH:mm:ss`);
  const [, year, month, day, hour, minute, second = '00'] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  if (date.getFullYear() !== Number(year) || date.getMonth() !== Number(month) - 1
    || date.getDate() !== Number(day) || date.getHours() !== Number(hour)
    || date.getMinutes() !== Number(minute) || date.getSeconds() !== Number(second)) {
    throw errParam(`${label}不是合法时间`);
  }
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

function calculateApprovedArriveTime(predictedArriveTime, delayDays) {
  if (!hasValue(predictedArriveTime)) throw errBiz('审批前预计到达时间缺失，无法审批通过');
  const normalized = normalizeDateTime(predictedArriveTime, '审批前预计到达时间');
  const date = new Date(normalized.replace(' ', 'T'));
  date.setTime(date.getTime() + Number(delayDays || 0) * 24 * 60 * 60 * 1000);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function calculateApprovedTaskTiming(task, delayDays) {
  const approvedArriveTime = calculateApprovedArriveTime(task.predicted_arrive_time, delayDays);
  return {
    approvedArriveTime,
    delayMinutes: delayMinutes(task.arrive_time, approvedArriveTime),
  };
}

function reportDate(value, label, endOfDay = false) {
  if (!hasValue(value)) return null;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text} ${endOfDay ? '23:59:59' : '00:00:00'}`;
  return normalizeDateTime(text, label);
}

function whereOf(q, access) {
  const where = ['t.deleted = 0'];
  const params = [];
  applyTaskScope(where, params, access);
  if (hasValue(q.task_no)) {
    where.push('t.task_no LIKE ?');
    params.push(`%${String(q.task_no).trim()}%`);
  }
  if (hasValue(q.apply_no)) {
    where.push('t.apply_no LIKE ?');
    params.push(`%${String(q.apply_no).trim()}%`);
  }
  if (hasValue(q.vin)) {
    where.push(`EXISTS (SELECT 1 FROM shipping_task_vehicle v
                        WHERE v.task_id = t.id AND v.deleted = 0 AND v.vin LIKE ?)`);
    params.push(`%${String(q.vin).trim()}%`);
  }
  if (hasValue(q.carrier_id)) {
    const carrierId = Number(q.carrier_id);
    if (!Number.isSafeInteger(carrierId) || carrierId <= 0) throw errParam('承运商筛选值不正确');
    where.push('t.carrier_id = ?');
    params.push(carrierId);
  }
  if (hasValue(q.exception_type)) {
    where.push('e.exception_type = ?');
    params.push(String(q.exception_type).trim());
  }
  if (hasValue(q.status)) {
    const status = String(q.status).trim();
    if (!REVIEW_STATUSES.includes(status)) throw errParam('审批状态筛选值不正确');
    where.push('e.status = ?');
    params.push(status);
  }
  const start = reportDate(q.report_start, '上报开始时间');
  const end = reportDate(q.report_end, '上报结束时间', true);
  if (start) {
    where.push('e.report_time >= ?');
    params.push(start);
  }
  if (end) {
    where.push('e.report_time <= ?');
    params.push(end);
  }
  return { whereSql: `WHERE ${where.join(' AND ')}`, params };
}

function selectSql() {
  return `SELECT e.*, t.task_no, t.order_no, t.apply_no, t.status AS task_status,
                 t.predicted_arrive_time AS current_predicted_arrive_time,
                 c.carrier_name,
                 (SELECT GROUP_CONCAT(v.vin ORDER BY v.id SEPARATOR ',')
                    FROM shipping_task_vehicle v
                   WHERE v.task_id = t.id AND v.deleted = 0) AS vin
          FROM transport_exception e
          JOIN shipping_task t ON t.id = e.task_id
          LEFT JOIN carrier c ON c.id = t.carrier_id`;
}

function viewOf(row) {
  let attachments = [];
  if (row.attachments) {
    try {
      const parsed = JSON.parse(row.attachments);
      attachments = Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      attachments = [];
    }
  }
  return { ...row, attachments };
}

async function listExceptions(req, res) {
  const access = await accessOf(req);
  assertPermission(access, 'exceptions:view');
  const q = queryOf(req, QUERY_ALIASES);
  const { page, size, offset } = pageOf({ ...q, size: q.size ?? q.pageSize ?? 20 });
  const { whereSql, params } = whereOf(q, access);
  const totalRows = await query(
    `SELECT COUNT(*) AS n FROM transport_exception e
     JOIN shipping_task t ON t.id = e.task_id ${whereSql}`,
    params,
  );
  const rows = await query(
    `${selectSql()} ${whereSql}
     ORDER BY e.report_time DESC, e.id DESC LIMIT ? OFFSET ?`,
    [...params, size, offset],
  );
  ok(res, pageData(rows.map(viewOf), Number(totalRows[0].n), page, size));
}

router.get('/', wrap(listExceptions));
router.post('/queryPage', wrap(listExceptions));

router.post('/:id/review', wrap(async (req, res) => {
  const startedAt = Date.now();
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw errParam('异常记录 ID 不正确');
  const access = await accessOf(req);
  assertPermission(access, 'exceptions:review');
  const b = req.body || {};
  const result = String(b.result || '').trim().toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(result)) throw errParam('审批结果 result 仅支持 APPROVED 或 REJECTED');
  if (b.version === undefined || b.version === null || b.version === ''
    || !Number.isInteger(Number(b.version)) || Number(b.version) < 0) {
    throw errParam('请携带正确的异常记录版本号 version');
  }
  const reviewComment = String(b.reviewComment || '').trim();
  if (result === 'REJECTED' && !reviewComment) throw errParam('驳回时审批意见必填');
  if (reviewComment.length > 500) throw errParam('审批意见不能超过 500 字');

  const reviewed = await withTransaction(async (conn) => {
    const [exceptionRows] = await conn.query('SELECT * FROM transport_exception WHERE id = ? FOR UPDATE', [id]);
    if (!exceptionRows.length) throw errNotFound('异常记录不存在');
    const exception = exceptionRows[0];
    const [taskRows] = await conn.query('SELECT * FROM shipping_task WHERE id = ? AND deleted = 0 FOR UPDATE', [exception.task_id]);
    if (!taskRows.length) throw errNotFound('关联运输任务不存在');
    const task = taskRows[0];
    assertTaskScope(access, task);
    if (exception.status !== 'PENDING') {
      if (exception.status !== result) {
        throw errState('该异常已审批，不能改为其他结果');
      }
      const [rows] = await conn.query(`${selectSql()} WHERE e.id = ?`, [id]);
      return { row: rows[0], idempotent: true };
    }
    if (Number(exception.version) !== Number(b.version)) throw errState('异常记录已变化，请刷新后重试');
    const reviewerId = Number(req.auth.sub) || null;
    const reviewerName = cutStr(req.auth.name || '系统管理员', 64);

    const originFeedback = String(exception.report_no || '').startsWith('ORIGIN-');
    if (result === 'APPROVED' && originFeedback) {
      await conn.query(
        `UPDATE transport_exception
         SET status = 'APPROVED', before_predicted_arrive_time = ?, approved_arrive_time = ?,
             review_comment = ?, reviewer_id = ?, reviewer_name = ?, review_time = NOW(), version = version + 1
         WHERE id = ?`,
        [
          task.predicted_arrive_time, task.predicted_arrive_time,
          reviewComment || '起点不一致仅作反馈，不调整预测到达',
          reviewerId, reviewerName, id,
        ],
      );
    } else if (result === 'APPROVED') {
      const { approvedArriveTime, delayMinutes: approvedDelayMinutes } = calculateApprovedTaskTiming(task, exception.delay_days);
      await conn.query(
        `UPDATE transport_exception
         SET status = 'APPROVED', before_predicted_arrive_time = ?, approved_arrive_time = ?,
             review_comment = ?, reviewer_id = ?, reviewer_name = ?, review_time = NOW(), version = version + 1
         WHERE id = ?`,
        [task.predicted_arrive_time, approvedArriveTime, reviewComment || null, reviewerId, reviewerName, id],
      );
      await conn.query(
        `UPDATE shipping_task
         SET predicted_arrive_time = ?, delay_minutes = ?, version = version + 1, update_id = ?, update_name = ?
         WHERE id = ?`,
        [approvedArriveTime, approvedDelayMinutes, reviewerId, reviewerName, task.id],
      );
    } else {
      await conn.query(
        `UPDATE transport_exception
         SET status = 'REJECTED', review_comment = ?, reviewer_id = ?, reviewer_name = ?,
             review_time = NOW(), version = version + 1
         WHERE id = ?`,
        [reviewComment, reviewerId, reviewerName, id],
      );
    }
    const [rows] = await conn.query(`${selectSql()} WHERE e.id = ?`, [id]);
    if (!originFeedback) {
      await createExceptionReviewOutbound(conn, {
        exception: rows[0],
        task,
        operator: { id: reviewerId, name: reviewerName },
      });
    }
    return { row: rows[0], idempotent: false };
  });

  const responsePayload = { ...viewOf(reviewed.row), idempotent: reviewed.idempotent };
  if (!reviewed.idempotent) {
    void logRequestOperation(req, {
      bizType: 'TASK_EXCEPTION_REVIEW',
      bizName: '异常审批',
      bizNo: reviewed.row?.task_no || reviewed.row?.report_no || String(id),
      operator: cutStr(req.auth?.name || '系统管理员', 64),
      responseBody: responsePayload,
      startedAt,
    });
  }
  ok(res, responsePayload,
    reviewed.idempotent ? '该异常已审批，返回已审批结果' : result === 'APPROVED' ? '审批通过' : '已驳回');
}));

module.exports = router;
module.exports.calculateApprovedTaskTiming = calculateApprovedTaskTiming;
