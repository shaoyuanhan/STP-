/**
 * 司机端 API（前缀 /api/portal/driver）
 * 权限：登录账号类型 DRIVER。任务只属于 token 里的那一份档案，也就是本次登录手机号。
 */
const { Router } = require('express');
const { query, withTransaction, nextSeq } = require('../db');
const {
  wrap, ok, pageOf, pageData, errNotFound, errBiz, errParam, errState,
  EXCEPTION_TYPES, PRE_ARRIVAL_TASK_STATUSES,
} = require('../helpers');
const { requireAuth } = require('../services/security');
const { requirePerm } = require('../services/access');
const { pickupTask, arriveTask, finishTask, withStatusLogNames, PICKUP_PHOTO_MIN } = require('../services/taskFlow');
const { shanghaiNowText, timelinessSql } = require('../services/taskEstimate');

const router = Router();
router.use(requireAuth(['DRIVER']));

const TAB_STATUS = {
  pending_pickup: ['CARRIER_ACCEPTED'],
  transit: ['PICKED', 'OUTBOUND', 'IN_TRANSIT'],
  pending_finish: ['ARRIVED'],
  finished: ['FINISHED'],
};

function taskSelect() {
  return `
  SELECT t.id, t.task_no, t.order_no, t.apply_no, t.customer_name, t.status,
         ${timelinessSql(shanghaiNowText())} AS timeliness,
         t.ship_location, t.pickup_area, t.pickup_address, t.delivery_area, t.delivery_address,
         t.plan_freight, t.actual_freight, t.mileage, t.actual_mileage,
         t.exception_fee, t.exception_desc,
         t.plan_pickup_date, t.outbound_date, t.ship_time, t.arrive_time, t.finish_time,
         t.create_time, t.version, c.carrier_name,
         (SELECT GROUP_CONCAT(v.vin ORDER BY v.id SEPARATOR '、') FROM shipping_task_vehicle v
           WHERE v.task_id = t.id AND v.deleted = 0) AS vins,
         (SELECT GROUP_CONCAT(v.vehicle_model ORDER BY v.id SEPARATOR '、') FROM shipping_task_vehicle v
           WHERE v.task_id = t.id AND v.deleted = 0) AS vehicle_models
  FROM shipping_task t
  LEFT JOIN carrier c ON c.id = t.carrier_id`;
}

function actionsOf(status) {
  if (status === 'CARRIER_ACCEPTED') return ['PICKUP'];
  if (status === 'IN_TRANSIT') return ['ARRIVE'];
  if (status === 'ARRIVED') return ['FINISH'];
  if (status === 'PICKED' || status === 'OUTBOUND') return ['WAIT_OUTBOUND'];
  return [];
}

function exceptionView(row) {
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

/** 我的任务列表 */
router.get('/tasks', wrap(async (req, res) => {
  await requirePerm(req, 'mini.tasks:view');
  const { page, size, offset } = pageOf(req.query);
  const tab = String(req.query.tab ?? '');
  const keyword = String(req.query.keyword ?? '').trim();
  const where = [
    't.deleted = 0',
    't.driver_id = ?',
    `EXISTS (
      SELECT 1 FROM driver d
      JOIN sys_account a ON a.id = ? AND a.deleted = 0
      WHERE d.id = t.driver_id AND d.deleted = 0 AND d.phone = a.phone
    )`,
  ];
  const params = [Number(req.auth.driverId), Number(req.auth.sub)];

  if (TAB_STATUS[tab]) {
    where.push(`t.status IN (${TAB_STATUS[tab].map(() => '?').join(',')})`);
    params.push(...TAB_STATUS[tab]);
  } else {
    where.push("t.status IN ('CARRIER_ACCEPTED','PICKED','OUTBOUND','IN_TRANSIT','ARRIVED','FINISHED')");
  }
  const like = (col, value) => {
    const v = String(value ?? '').trim();
    if (!v) return;
    where.push(`${col} LIKE ?`);
    params.push(`%${v}%`);
  };
  like('t.task_no', req.query.task_no);
  like('t.order_no', req.query.order_no);
  like('t.apply_no', req.query.apply_no);
  like('t.customer_name', req.query.customer_name);
  const vin = String(req.query.vin ?? '').trim();
  if (vin) {
    where.push(`EXISTS (
      SELECT 1 FROM shipping_task_vehicle v WHERE v.task_id = t.id AND v.deleted = 0 AND v.vin LIKE ?
    )`);
    params.push(`%${vin}%`);
  }
  if (keyword) {
    const kw = `%${keyword}%`;
    where.push(`(t.task_no LIKE ? OR t.customer_name LIKE ? OR EXISTS (
      SELECT 1 FROM shipping_task_vehicle v WHERE v.task_id = t.id AND v.deleted = 0 AND v.vin LIKE ?
    ))`);
    params.push(kw, kw, kw);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRows = await query(`SELECT COUNT(*) AS n FROM shipping_task t ${whereSql}`, params);
  const rows = await query(
    `${taskSelect()} ${whereSql} ORDER BY t.create_time DESC, t.id DESC LIMIT ? OFFSET ?`,
    [...params, size, offset]
  );
  ok(res, pageData(rows, Number(totalRows[0].n), page, size));
}));

router.get('/tasks/:id/exceptions', wrap(async (req, res) => {
  await requirePerm(req, 'mini.tasks:view');
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw errParam('任务 ID 不正确');
  const [task] = await query(
    `SELECT t.id
       FROM shipping_task t
       JOIN driver d ON d.id = t.driver_id AND d.deleted = 0
       JOIN sys_account a ON a.id = ? AND a.deleted = 0 AND a.phone = d.phone
      WHERE t.id = ? AND t.driver_id = ? AND t.deleted = 0`,
    [Number(req.auth.sub), id, Number(req.auth.driverId)],
  );
  if (!task) throw errNotFound('任务不存在或未指派给您');
  const rows = await query(
    'SELECT * FROM transport_exception WHERE task_id = ? ORDER BY report_time DESC, id DESC LIMIT 100',
    [id],
  );
  ok(res, rows.map(exceptionView));
}));

router.post('/tasks/:id/exceptions', wrap(async (req, res) => {
  await requirePerm(req, 'mini.tasks:arrive');
  const taskId = Number(req.params.id);
  if (!Number.isSafeInteger(taskId) || taskId <= 0) throw errParam('任务 ID 不正确');
  const b = req.body || {};
  const requestNo = String(b.request_no || '').trim();
  const exceptionType = String(b.exception_type || '').trim();
  const reason = String(b.reason || '').trim();
  if (!requestNo) throw errParam('请求编号不能为空');
  if (requestNo.length > 64) throw errParam('请求编号不能超过 64 字');
  if (!exceptionType) throw errParam('请选择异常类型');
  if (exceptionType.length > 64) throw errParam('异常类型不能超过 64 字');
  if (!EXCEPTION_TYPES.includes(exceptionType)) throw errParam(`异常类型仅支持${EXCEPTION_TYPES.join('、')}`);
  if (b.delay_days === undefined || b.delay_days === null || b.delay_days === ''
    || !Number.isFinite(Number(b.delay_days)) || Number(b.delay_days) < 0
    || Math.round(Number(b.delay_days) * 2) !== Number(b.delay_days) * 2) {
    throw errParam('申报延期天数必须为大于或等于 0 的半天的整数倍');
  }
  if (!reason) throw errParam('请填写异常原因');
  if (reason.length > 500) throw errParam('异常原因不能超过 500 字');
  if (b.attachments !== undefined && !Array.isArray(b.attachments)) throw errParam('异常附件必须为地址数组');
  const attachments = (b.attachments || []).map((item) => String(item || '').trim()).filter(Boolean);
  if (attachments.length > 6) throw errParam('异常照片最多上传 6 张');
  if (attachments.some((item) => !/^https?:\/\//i.test(item) && !item.startsWith('/static/'))) {
    throw errParam('异常附件仅支持 http(s) 或站内文件地址');
  }

  const result = await withTransaction(async (conn) => {
    const [taskRows] = await conn.query(
      `SELECT t.*, d.driver_name
         FROM shipping_task t
         JOIN driver d ON d.id = t.driver_id AND d.deleted = 0
         JOIN sys_account a ON a.id = ? AND a.deleted = 0 AND a.phone = d.phone
        WHERE t.id = ? AND t.driver_id = ? AND t.deleted = 0
        FOR UPDATE`,
      [Number(req.auth.sub), taskId, Number(req.auth.driverId)],
    );
    if (!taskRows.length) throw errNotFound('任务不存在或未指派给您');
    const task = taskRows[0];
    const [existingRows] = await conn.query(
      'SELECT * FROM transport_exception WHERE request_no = ? FOR UPDATE',
      [requestNo],
    );
    if (existingRows.length) {
      if (Number(existingRows[0].task_id) !== taskId) throw errBiz('请求编号已被使用');
      return { row: { ...existingRows[0], task_no: task.task_no }, idempotent: true };
    }
    if (!PRE_ARRIVAL_TASK_STATUSES.includes(task.status)) {
      throw errState('任务已到达或已结束，不允许再上报运输异常');
    }
    const reportNo = await nextSeq('YC', conn);
    const [inserted] = await conn.query(
      `INSERT INTO transport_exception
        (report_no, request_no, task_id, exception_type, delay_days, reason, reporter, report_time, attachments)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
      [reportNo, requestNo, taskId, exceptionType, Number(b.delay_days), reason, task.driver_name,
        attachments.length ? JSON.stringify(attachments) : null],
    );
    const [rows] = await conn.query('SELECT * FROM transport_exception WHERE id = ?', [inserted.insertId]);
    return { row: { ...rows[0], task_no: task.task_no }, idempotent: false };
  });

  ok(res, { ...exceptionView(result.row), idempotent: result.idempotent },
    result.idempotent ? '重复提交，返回首次上报结果' : '异常上报成功，等待 STP 审批');
}));

/** 任务详情 */
router.get('/tasks/:id', wrap(async (req, res) => {
  await requirePerm(req, 'mini.tasks:view');
  const id = Number(req.params.id);
  const [task] = await query(
    `SELECT t.*, ${timelinessSql(shanghaiNowText())} AS timeliness,
            (SELECT GROUP_CONCAT(v.vin ORDER BY v.id SEPARATOR '、') FROM shipping_task_vehicle v
              WHERE v.task_id = t.id AND v.deleted = 0) AS vins,
            c.carrier_name, c.contact_person AS carrier_contact, c.contact_phone AS carrier_phone,
            d.driver_name, d.phone AS driver_phone
     FROM shipping_task t
     LEFT JOIN carrier c ON c.id = t.carrier_id
     LEFT JOIN driver d ON d.id = t.driver_id
     WHERE t.id = ? AND t.deleted = 0`,
    [id]
  );
  if (!task) throw errNotFound('任务不存在');
  if (Number(task.driver_id) !== Number(req.auth.driverId)) throw errBiz('该任务未指派给您');
  const [own] = await query(
    `SELECT d.id FROM driver d
      JOIN sys_account a ON a.id = ? AND a.deleted = 0
     WHERE d.id = ? AND d.deleted = 0 AND d.phone = a.phone`,
    [Number(req.auth.sub), Number(req.auth.driverId)]
  );
  if (!own) throw errBiz('该任务不属于当前登录手机号的司机档案');

  const [vehicles, logs, files] = await Promise.all([
    query('SELECT * FROM shipping_task_vehicle WHERE task_id = ? AND deleted = 0 ORDER BY id', [id]),
    query('SELECT * FROM task_status_log WHERE task_id = ? AND deleted = 0 ORDER BY create_time, id', [id]),
    query('SELECT * FROM task_file WHERE task_id = ? AND deleted = 0 ORDER BY id', [id]),
  ]);

  ok(res, {
    task,
    vehicles,
    status_logs: withStatusLogNames(logs),
    files,
    allowed_actions: actionsOf(task.status),
    pickup_photo_min: PICKUP_PHOTO_MIN,
    dev_tools: (process.env.PORTAL_DEV_TOOLS || '1') === '1',
  });
}));

/** 确认提车（照片强制） */
router.post('/tasks/:id/pickup', wrap(async (req, res) => {
  await requirePerm(req, 'mini.tasks:pickup');
  const result = await pickupTask({
    taskId: Number(req.params.id),
    driverId: req.auth.driverId,
    version: req.body.version,
    photos: req.body.photos,
    pickupDate: req.body.pickup_date,
    operator: req.auth.name,
  });
  ok(res, result, result.status === 'IN_TRANSIT' ? '提车确认成功，任务已进入在途' : '提车确认成功，等待仓库出库');
}));

/** 确认到达（必须已在途；实际运费必填） */
router.post('/tasks/:id/arrive', wrap(async (req, res) => {
  await requirePerm(req, 'mini.tasks:arrive');
  const result = await arriveTask({
    taskId: Number(req.params.id),
    driverId: req.auth.driverId,
    version: req.body.version,
    photos: req.body.photos,
    actualFreight: req.body.actual_freight,
    longitude: req.body.longitude,
    latitude: req.body.latitude,
    locationDesc: req.body.location_desc,
    exceptionFee: req.body.exception_fee,
    exceptionDesc: req.body.exception_desc,
    arriveTime: req.body.arrive_time,
    operator: req.auth.name,
  });
  ok(res, result, `到达确认成功，已生成运费单 ${result.freight_no}`);
}));

/** 结单 */
router.post('/tasks/:id/finish', wrap(async (req, res) => {
  await requirePerm(req, 'mini.tasks:finish');
  const result = await finishTask({
    taskId: Number(req.params.id),
    driverId: req.auth.driverId,
    version: req.body.version,
    photos: req.body.photos,
    receiver: req.body.receiver,
    remark: req.body.remark,
    operator: req.auth.name,
  });
  ok(res, result, '任务已结单');
}));

/** 消息中心 */
router.get('/notifications', wrap(async (req, res) => {
  await requirePerm(req, 'mini.tasks:view');
  const rows = await query(
    `SELECT * FROM notification
     WHERE receiver_type = 'DRIVER' AND receiver_id = ? AND channel = 'INBOX' AND deleted = 0
     ORDER BY id DESC LIMIT 100`,
    [req.auth.driverId]
  );
  ok(res, rows);
}));

router.post('/notifications/:id/read', wrap(async (req, res) => {
  await requirePerm(req, 'mini.tasks:view');
  await query(
    `UPDATE notification SET read_status = 1
     WHERE id = ? AND receiver_type = 'DRIVER' AND receiver_id = ?`,
    [Number(req.params.id), req.auth.driverId]
  );
  ok(res, null);
}));

module.exports = router;
