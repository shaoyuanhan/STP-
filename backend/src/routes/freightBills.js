/**
 * 结算管理 - 应付运费对账（契约 5.6）
 * 规则：到达时生成运费单（待对账）；修改运费仅待对账可改（已对账 A0002），每次修改写调整记录；
 *       确认对账 0→1，写入结算实际运费并记录当前操作人
 */
const { Router } = require('express');
const { query, withTransaction } = require('../db');
const {
  wrap, ok, errParam, errBiz, errState, errNotFound,
  pageOf, pageData, queryOf, assertAmount, applyTaskScope: applyTypeScope, assertTaskInScope,
} = require('../helpers');
const { sendXlsx, text, dateTime } = require('../exporter');
const { requirePerm } = require('../services/access');
const { logRequestOperation } = require('../services/operationLogger');

const router = Router();

const FREIGHT_QUERY_ALIASES = {
  freightNo: 'freight_no',
  taskNo: 'task_no',
  orderNo: 'order_no',
  applyNo: 'apply_no',
  carrierId: 'carrier_id',
  taskStatus: 'task_status',
  reconcileStatus: 'reconcile_status',
  startTime: 'start_time',
  endTime: 'end_time',
};

/** 列表与导出共用的筛选条件 */
function freightWhere(q, req) {
  const {
    freight_no = '', task_no = '', order_no = '', apply_no = '', vin = '', carrier_id = '', task_status = '',
    reconcile_status = '', start_time = '', end_time = '',
  } = q;
  const where = ['f.deleted = 0'];
  const params = [];
  if (freight_no) where.push('f.freight_no LIKE ?'), params.push(`%${freight_no}%`);
  if (task_no) where.push('f.task_no LIKE ?'), params.push(`%${task_no}%`);
  if (order_no) where.push('t.order_no LIKE ?'), params.push(`%${order_no}%`);
  if (apply_no) where.push('t.apply_no LIKE ?'), params.push(`%${apply_no}%`);
  if (vin) {
    where.push('EXISTS (SELECT 1 FROM shipping_task_vehicle v WHERE v.task_id = f.task_id AND v.deleted = 0 AND v.vin LIKE ?)');
    params.push(`%${vin}%`);
  }
  if (carrier_id) where.push('f.carrier_id = ?'), params.push(Number(carrier_id));
  if (task_status) where.push('t.status = ?'), params.push(String(task_status));
  if (reconcile_status !== '' && reconcile_status !== undefined && reconcile_status !== null) {
    where.push('f.reconcile_status = ?');
    params.push(Number(reconcile_status));
  }
  if (start_time) {
    where.push('f.create_time >= ?');
    params.push(String(start_time).length === 10 ? `${start_time} 00:00:00` : start_time);
  }
  if (end_time) {
    where.push('f.create_time <= ?');
    params.push(String(end_time).length === 10 ? `${end_time} 23:59:59` : end_time);
  }
  applyTypeScope(req, where, params, 't');
  return { whereSql: `WHERE ${where.join(' AND ')}`, params };
}

/** 导出列（与列表展示一致） */
const FREIGHT_EXPORT_COLUMNS = [
  { header: '运费单号', value: (r) => r.freight_no, width: 20 },
  { header: '任务单号', value: (r) => r.task_no, width: 20 },
  { header: '订单号', value: (r) => text(r.order_no), width: 20 },
  { header: '客户', value: (r) => text(r.customer_name), width: 20 },
  { header: '承运商', value: (r) => text(r.carrier_name), width: 24 },
  { header: '起点', value: (r) => text(r.start_location), width: 20 },
  { header: '终点', value: (r) => text(r.end_location), width: 20 },
  { header: '上游计划里程（km）', value: (r) => r.mileage, type: 'number', width: 16 },
  { header: '系统里程（km）', value: (r) => r.stp_plan_mileage, type: 'number', width: 16 },
  { header: '实测里程（km）', value: (r) => r.actual_mileage, type: 'number', width: 14 },
  { header: '承运商申报里程（km）', value: (r) => r.carrier_reported_mileage, type: 'number', width: 18 },
  { header: '实际终点', value: (r) => text(r.actual_end_address), width: 28 },
  { header: '上游计划运费（元）', value: (r) => r.upstream_plan_freight, type: 'number', width: 16 },
  { header: '系统运费（元）', value: (r) => r.stp_plan_freight, type: 'number', width: 16 },
  { header: '实测运费（元）', value: (r) => r.actual_calc_freight, type: 'number', width: 16 },
  { header: '承运商申报运费（元）', value: (r) => r.carrier_reported_freight, type: 'number', width: 18 },
  { header: '待核运费（元）', value: (r) => pendingSettlementFreight(r), type: 'number', width: 16 },
  { header: '结算运费（元）', value: (r) => r.actual_freight, type: 'number', width: 16 },
  { header: '异常费用（元）', value: (r) => r.exception_fee, type: 'number', width: 12 },
  { header: '异常描述', value: (r) => text(r.exception_desc), width: 30 },
  { header: '对账状态', value: (r) => (Number(r.reconcile_status) === 1 ? '已对账' : '待对账'), width: 10 },
  { header: '对账人', value: (r) => text(r.reconciler), width: 12 },
  { header: '对账时间', value: (r) => dateTime(r.reconcile_time), width: 18 },
  { header: '到达时间', value: (r) => dateTime(r.create_time), width: 18 },
  { header: '完结时间', value: (r) => dateTime(r.finish_time), width: 18 },
];

const BILL_SELECT = `
  SELECT f.*,
         COALESCE(f.stp_plan_mileage, t.route_mileage) AS stp_plan_mileage,
         COALESCE(f.upstream_plan_freight, CASE WHEN t.task_source = 'MANUAL' THEN NULL ELSE t.crm_plan_freight END) AS upstream_plan_freight,
         COALESCE(f.stp_plan_freight, f.plan_freight, t.plan_freight) AS stp_plan_freight,
         COALESCE(f.carrier_reported_mileage, t.carrier_reported_mileage) AS carrier_reported_mileage,
         COALESCE(f.carrier_reported_freight, t.carrier_reported_freight) AS carrier_reported_freight,
         COALESCE(f.actual_calc_freight, t.actual_calc_freight) AS actual_calc_freight,
         c.carrier_name, c.carrier_code,
         d.driver_name,
         t.customer_name, t.order_no, t.apply_no, t.status AS task_status, t.task_type, t.task_source
  FROM freight_bill f
  LEFT JOIN carrier c ON c.id = f.carrier_id
  LEFT JOIN driver d ON d.id = f.driver_id
  LEFT JOIN shipping_task t ON t.id = f.task_id`;

function pendingSettlementFreight(bill) {
  return Number(
    bill.pending_freight
    ?? bill.carrier_reported_freight
    ?? bill.actual_calc_freight
    ?? bill.stp_plan_freight
    ?? bill.plan_freight
    ?? bill.upstream_plan_freight
    ?? 0,
  );
}

/** 运费单列表：多条件筛选 + 合计金额 */
async function listFreightBills(req, res) {
  await requirePerm(req, 'freight:view');
  const q = queryOf(req, FREIGHT_QUERY_ALIASES);
  const { page, size, offset } = pageOf(q);
  const { whereSql, params } = freightWhere(q, req);

  const totalRows = await query(`SELECT COUNT(*) AS n FROM freight_bill f LEFT JOIN shipping_task t ON t.id = f.task_id ${whereSql}`, params);
  const sumRows = await query(
    `SELECT COALESCE(SUM(f.actual_freight), 0) AS actual_amount,
            COALESCE(SUM(f.exception_fee), 0) AS exception_amount,
            COALESCE(SUM(COALESCE(f.stp_plan_freight, f.plan_freight)), 0) AS plan_amount,
            COALESCE(SUM(f.upstream_plan_freight), 0) AS upstream_plan_amount,
            COALESCE(SUM(COALESCE(f.stp_plan_freight, f.plan_freight)), 0) AS stp_plan_amount,
            COALESCE(SUM(f.carrier_reported_freight), 0) AS carrier_reported_amount,
            COALESCE(SUM(f.actual_calc_freight), 0) AS actual_calc_amount
     FROM freight_bill f LEFT JOIN shipping_task t ON t.id = f.task_id ${whereSql}`,
    params
  );
  const list = await query(`${BILL_SELECT} ${whereSql} ORDER BY f.create_time DESC, f.id DESC LIMIT ? OFFSET ?`, [...params, size, offset]);
  ok(res, pageData(list, Number(totalRows[0].n), page, size, {
    amount: Number(sumRows[0].actual_amount),
    actual_amount: Number(sumRows[0].actual_amount),
    exception_amount: Number(sumRows[0].exception_amount),
    plan_amount: Number(sumRows[0].plan_amount),
    upstream_plan_amount: Number(sumRows[0].upstream_plan_amount),
    stp_plan_amount: Number(sumRows[0].stp_plan_amount),
    carrier_reported_amount: Number(sumRows[0].carrier_reported_amount),
    actual_calc_amount: Number(sumRows[0].actual_calc_amount),
  }));
}
router.get('/', wrap(listFreightBills));
router.post('/queryPage', wrap(listFreightBills));

/** 导出：按当前筛选条件导出全部（不分页） */
async function exportFreightBills(req, res) {
  await requirePerm(req, 'freight:export');
  const { whereSql, params } = freightWhere(queryOf(req, FREIGHT_QUERY_ALIASES), req);
  const rows = await query(
    `${BILL_SELECT} ${whereSql} ORDER BY f.create_time DESC, f.id DESC LIMIT 50000`,
    params
  );
  sendXlsx(res, { prefix: '应付运费对账', sheetName: '运费单', columns: FREIGHT_EXPORT_COLUMNS, rows });
}
router.get('/export', wrap(exportFreightBills));
router.post('/export', wrap(exportFreightBills));

/** 费用明细：运费单 + 调整记录（无修改则空数组） */
router.get('/:id/detail', wrap(async (req, res) => {
  await requirePerm(req, 'freight:view');
  const id = Number(req.params.id);
  const detailWhere = ['f.id = ?', 'f.deleted = 0'];
  const detailParams = [id];
  applyTypeScope(req, detailWhere, detailParams, 't');
  const [bill] = await query(`${BILL_SELECT} WHERE ${detailWhere.join(' AND ')}`, detailParams);
  if (!bill) throw errNotFound('运费单不存在');
  const adjustLogs = await query(
    'SELECT * FROM freight_adjust_log WHERE freight_bill_id = ? AND deleted = 0 ORDER BY create_time, id',
    [id]
  );
  ok(res, { bill, adjustLogs });
}));

/** 修改运费：仅「待对账」可改（已对账 A0002），写调整记录（每次修改一条） */
router.put('/:id/freight', wrap(async (req, res) => {
  const access = await requirePerm(req, 'freight:adjust');
  const operator = access.accountName || req.auth?.name || '系统管理员';
  const id = Number(req.params.id);
  const amount = assertAmount(req.body.actual_freight ?? req.body.actualFreight, { label: '实际运费' });
  const reason = String(req.body.reason ?? req.body.adjustReason ?? '').trim();
  if (!reason) throw errParam('请填写修改原因');
  if (reason.length > 255) throw errParam('修改原因不能超过 255 字');

  const result = await withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM freight_bill WHERE id = ? AND deleted = 0 FOR UPDATE', [id]);
    if (!rows.length) throw errNotFound('运费单不存在');
    const bill = rows[0];
    const [tasks] = await conn.query('SELECT task_type, carrier_id FROM shipping_task WHERE id = ? AND deleted = 0', [bill.task_id]);
    assertTaskInScope(req, tasks[0] || { task_type: 'DELIVERY', carrier_id: bill.carrier_id });
    if (Number(bill.reconcile_status) === 1) throw errBiz('该运费单已对账，不可修改运费');
    const beforeFreight = pendingSettlementFreight(bill);
    if (beforeFreight === amount) throw errBiz('新运费与当前运费一致，无需修改');

    await conn.query(
      'UPDATE freight_bill SET pending_freight = ?, update_name = ? WHERE id = ?',
      [amount, operator, id]
    );
    await conn.query(
      `INSERT INTO freight_adjust_log (freight_bill_id, freight_no, before_freight, after_freight, adjust_reason, operator, create_name, update_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, bill.freight_no, beforeFreight, amount, reason, operator, operator, operator]
    );
    return { bill, before: beforeFreight, after: amount };
  });

  const responsePayload = {
    id,
    freight_no: result.bill.freight_no,
    before_freight: result.before,
    after_freight: result.after,
    actual_freight: null,
  };
  void logRequestOperation(req, {
    bizType: 'FREIGHT_ADJUST',
    bizName: '修改运费',
    bizNo: result.bill.freight_no,
    operator,
    responseBody: responsePayload,
  });
  ok(res, responsePayload, '运费修改成功，已记录调整日志，确认对账后生效');
}));

/** 确认对账：待对账 0→1，写入结算实际运费并同步回写发运任务/车辆 */
router.post('/:id/reconcile', wrap(async (req, res) => {
  const access = await requirePerm(req, 'freight:reconcile');
  const operator = access.accountName || req.auth?.name || '系统管理员';
  const id = Number(req.params.id);
  const result = await withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM freight_bill WHERE id = ? AND deleted = 0 FOR UPDATE', [id]);
    if (!rows.length) throw errNotFound('运费单不存在');
    const bill = rows[0];
    const [tasks] = await conn.query('SELECT task_type, carrier_id FROM shipping_task WHERE id = ? AND deleted = 0', [bill.task_id]);
    assertTaskInScope(req, tasks[0] || { task_type: 'DELIVERY', carrier_id: bill.carrier_id });
    if (Number(bill.reconcile_status) === 1) throw errState('该运费单已对账，请勿重复操作');
    const actualFreight = pendingSettlementFreight(bill);

    await conn.query(
      `UPDATE freight_bill
          SET actual_freight = ?, reconcile_status = 1, reconcile_time = NOW(),
              reconciler = ?, update_name = ?
        WHERE id = ?`,
      [actualFreight, operator, operator, id]
    );
    await conn.query(
      'UPDATE shipping_task SET actual_freight = ?, update_name = ? WHERE id = ? AND deleted = 0',
      [actualFreight, operator, bill.task_id]
    );
    await conn.query(
      'UPDATE shipping_task_vehicle SET actual_freight = ?, update_name = ? WHERE task_id = ? AND deleted = 0',
      [actualFreight, operator, bill.task_id]
    );
    return { bill, actualFreight };
  });

  const responsePayload = {
    id,
    freight_no: result.bill.freight_no,
    actual_freight: result.actualFreight,
    reconcile_status: 1,
    reconciler: operator,
  };
  void logRequestOperation(req, {
    bizType: 'FREIGHT_RECONCILE',
    bizName: '确认对账',
    bizNo: result.bill.freight_no,
    operator,
    responseBody: responsePayload,
  });
  ok(res, responsePayload, '确认对账成功，结算运费已生成');
}));

module.exports = router;
