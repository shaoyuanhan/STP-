/**
 * 电子签章 - 电子签台账（契约 5.7）
 * 生命周期：WAIT_SIGN 待签署 → SIGNED 已签署 / CANCELLED 已取消（任务取消时关联待签署电子签同步置为已取消）
 */
const { Router } = require('express');
const { query } = require('../db');
const { wrap, ok, pageOf, pageData, queryOf } = require('../helpers');
const { sendXlsx, text, dateTime } = require('../exporter');

const router = Router();

const SIGN_STATUS_LABELS = {
  WAIT_SIGN: '签署中',
  SIGNED: '已完成',
  REVOKED: '已撤销',
  EXPIRED: '已过期',
  REJECTED: '已拒签',
  CANCELLED: '已撤销',
};

const TASK_STATUS_LABELS = {
  WAIT_DISPATCH: '待派单',
  DISPATCHED: '已派单',
  CARRIER_ACCEPTED: '承运商已接单',
  OUTBOUND: '已出库',
  PICKED: '已提车',
  IN_TRANSIT: '在途',
  ARRIVED: '已到达',
  FINISHED: '已完结',
  CANCELLED: '已取消',
};

const ESIGN_QUERY_ALIASES = {
  esignId: 'esign_id',
  taskNo: 'task_no',
  orderNo: 'order_no',
  applyNo: 'apply_no',
  signStatus: 'sign_status',
};
const ESIGN_STATUS_BY_CODE = {
  1: 'WAIT_SIGN',
  2: 'SIGNED',
  3: 'REVOKED',
  5: 'EXPIRED',
  7: 'REJECTED',
};

function esignQuery(req) {
  const q = queryOf(req, ESIGN_QUERY_ALIASES);
  if (q.sign_status !== undefined && q.sign_status !== '') {
    q.sign_status = ESIGN_STATUS_BY_CODE[q.sign_status] || q.sign_status;
  }
  return q;
}

/** 列表与导出共用筛选：esign_id/task_no/vin/order_no/apply_no/sign_status/委托方/客户 */
function esignWhere(q) {
  const { esign_id = '', task_no = '', vin = '', order_no = '', apply_no = '', sign_status = '', handover = '', consignor = '', signer_customer = '' } = q;
  const where = ['e.deleted = 0'];
  const params = [];
  if (esign_id) where.push('e.esign_id LIKE ?'), params.push(`%${esign_id}%`);
  if (task_no) where.push('e.task_no LIKE ?'), params.push(`%${task_no}%`);
  if (vin) where.push('e.vin LIKE ?'), params.push(`%${vin}%`);
  if (order_no) where.push('t.order_no LIKE ?'), params.push(`%${order_no}%`);
  if (apply_no) where.push('e.apply_no LIKE ?'), params.push(`%${apply_no}%`);
  if (handover === 'customer') where.push("e.sign_party LIKE '%客户%'");
  else if (handover === 'logistics') where.push("(e.sign_party IS NULL OR e.sign_party NOT LIKE '%客户%')");
  const consignorKey = String(consignor).trim();
  if (consignorKey) where.push('e.party_consignor LIKE ?'), params.push(`%${consignorKey}%`);
  const customerKey = String(signer_customer).trim();
  if (customerKey) {
    where.push('e.party_customer IS NOT NULL');
    where.push('e.party_customer LIKE ?');
    params.push(`%${customerKey}%`);
  }
  if (sign_status === 'REVOKED') where.push("e.sign_status IN ('REVOKED','CANCELLED')");
  else if (sign_status) where.push('e.sign_status = ?'), params.push(sign_status);
  return { whereSql: `WHERE ${where.join(' AND ')}`, params };
}

const ESIGN_SELECT = `
  SELECT e.*, t.status AS task_status, t.customer_name, t.order_no, t.factory, c.carrier_name
  FROM esign_record e
  LEFT JOIN shipping_task t ON t.id = e.task_id
  LEFT JOIN carrier c ON c.id = t.carrier_id`;

/** 导出列（与列表展示一致） */
const ESIGN_EXPORT_COLUMNS = [
  { header: '电子签 ID', value: (r) => (String(r.sign_party || '').includes('客户') ? `ES-CUST-${String(r.task_no || '').replace(/^FY/, '')}` : `ES-DW-${String(r.task_no || '').replace(/^FY/, '')}`), width: 28 },
  { header: '任务单号', value: (r) => text(r.task_no), width: 20 },
  { header: '订单号', value: (r) => text(r.order_no), width: 20 },
  { header: '发运申请号', value: (r) => text(r.apply_no), width: 20 },
  { header: 'VIN', value: (r) => text(r.vin), width: 22 },
  { header: '签署类型', value: (r) => (String(r.sign_party || '').includes('客户') ? '客户交接单' : '物流交接单'), width: 16 },
  { header: '委托方', value: (r) => text(r.party_consignor), width: 22 },
  { header: '承运商', value: (r) => text(r.party_carrier), width: 22 },
  { header: '客户', value: (r) => text(r.party_customer), width: 24 },
  { header: '发起时间', value: (r) => dateTime(r.initiate_time), width: 18 },
  { header: '签署状态', value: (r) => SIGN_STATUS_LABELS[r.sign_status] || r.sign_status, width: 10 },
  { header: '签署时间', value: (r) => dateTime(r.sign_time), width: 18 },
  { header: '任务状态', value: (r) => TASK_STATUS_LABELS[r.task_status] || text(r.task_status), width: 14 },
  { header: '创建时间', value: (r) => dateTime(r.create_time), width: 18 },
];

/** 台账列表：esign_id/task_no/vin/order_no/apply_no/sign_status 筛选 */
const listEsigns = wrap(async (req, res) => {
  const q = esignQuery(req);
  const { page, size, offset } = pageOf(q);
  const { whereSql, params } = esignWhere(q);

  const totalRows = await query(
    `SELECT COUNT(*) AS n FROM esign_record e LEFT JOIN shipping_task t ON t.id = e.task_id ${whereSql}`,
    params
  );
  const list = await query(
    `${ESIGN_SELECT}
     ${whereSql}
     ORDER BY e.task_no, FIELD(e.sign_party, '深向、狮桥', '狮桥、客户'), e.id DESC
     LIMIT ? OFFSET ?`,
    [...params, size, offset]
  );
  ok(res, pageData(list, Number(totalRows[0].n), page, size));
});

/** 导出：按当前筛选条件导出全部（不分页） */
const exportEsigns = wrap(async (req, res) => {
  const { whereSql, params } = esignWhere(esignQuery(req));
  const rows = await query(
    `${ESIGN_SELECT}
     ${whereSql}
     ORDER BY e.task_no, FIELD(e.sign_party, '深向、狮桥', '狮桥、客户'), e.id DESC
     LIMIT 50000`,
    params
  );
  sendXlsx(res, { prefix: '电子签台账', sheetName: '电子签', columns: ESIGN_EXPORT_COLUMNS, rows });
});

router.get('/', listEsigns);
router.post('/queryPage', listEsigns);
router.get('/export', exportEsigns);
router.post('/export', exportEsigns);

module.exports = router;
