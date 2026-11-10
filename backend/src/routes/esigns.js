/**
 * 电子签章 - 电子签台账（契约 5.7）
 * 行粒度：以 VIN 为主键挂电子签号，一个电子签+一个 VIN 为一行明细（一签多 VIN 拆行），列表按 VIN 分组
 * 签署状态：签署中 / 已完成 / 已撤销 / 已过期 / 已拒签。
 */
const { Router } = require('express');
const { query } = require('../db');
const { wrap, ok, pageOf, pageData, queryOf, errParam } = require('../helpers');
const { sendXlsx, text, dateTime } = require('../exporter');
const { groupEsignRowsByVin } = require('../services/esignVin');

const router = Router();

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
const SIGN_STATUS_LABELS = {
  WAIT_SIGN: '签署中',
  SIGNED: '已完成',
  REVOKED: '已撤销',
  EXPIRED: '已过期',
  REJECTED: '已拒签',
  CANCELLED: '已撤销',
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

/** 列表与导出共用筛选：esign_id/task_no/vin/order_no/apply_no/sign_status（CRM 原文透传等值匹配）/委托方/承运商/客户 */
function esignWhere(q) {
  const { esign_id = '', task_no = '', vin = '', order_no = '', apply_no = '', sign_status = '', task_status = '', handover = '', consignor = '', carrier = '', signer_customer = '' } = q;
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
  const carrierKey = String(carrier).trim();
  if (carrierKey) where.push('e.party_carrier LIKE ?'), params.push(`%${carrierKey}%`);
  const customerKey = String(signer_customer).trim();
  if (customerKey) {
    where.push('e.party_customer IS NOT NULL');
    where.push('e.party_customer LIKE ?');
    params.push(`%${customerKey}%`);
  }
  if (sign_status) where.push('e.sign_status = ?'), params.push(sign_status);
  if (task_status) where.push('t.status = ?'), params.push(String(task_status).trim());
  where.push(`e.sign_status NOT LIKE '深向-客户:%'`);
  where.push(`e.sign_status NOT LIKE '深向-客户-%'`);
  where.push(`(
    e.sign_status = '已废弃'
    OR (e.sign_status IN ('深向-物流:待物流签署','深向-物流:已完成签署')
      AND t.status IN ('IN_TRANSIT','ARRIVED','FINISHED'))
    OR (e.sign_status IN ('深向-物流-客户:待客户签署','深向-物流-客户:待物流签署')
      AND t.status IN ('ARRIVED','FINISHED'))
    OR (e.sign_status = '已完成签署' AND e.party_customer IS NULL
      AND t.status IN ('IN_TRANSIT','ARRIVED','FINISHED'))
    OR (e.sign_status = '已完成签署' AND e.party_customer IS NOT NULL
      AND t.status IN ('ARRIVED','FINISHED'))
  )`);
  return { whereSql: `WHERE ${where.join(' AND ')}`, params };
}

const ESIGN_SELECT = `
  SELECT e.*, t.status AS task_status, t.customer_name, t.order_no, t.factory, c.carrier_name
  FROM esign_record e
  LEFT JOIN shipping_task t ON t.id = e.task_id
  LEFT JOIN carrier c ON c.id = t.carrier_id`;

/** 导出列（与列表展示一致：VIN 首列；电子签 ID 优先展示 CRM 同步的真实签号，缺失时回退原型编号） */
const ESIGN_EXPORT_COLUMNS = [
  { header: 'VIN', value: (r) => text(r.vin), width: 22 },
  { header: '任务单号', value: (r) => text(r.task_no), width: 20 },
  { header: '订单号', value: (r) => text(r.order_no), width: 20 },
  { header: '发运申请号', value: (r) => text(r.apply_no), width: 20 },
  { header: '委托方', value: (r) => text(r.party_consignor), width: 22 },
  { header: '承运商', value: (r) => text(r.party_carrier), width: 22 },
  { header: '客户', value: (r) => text(r.party_customer), width: 24 },
  { header: '发起时间', value: (r) => dateTime(r.initiate_time), width: 18 },
  { header: '物流电子签状态', value: (r) => SIGN_STATUS_LABELS[r.logistics_sign_status] || r.logistics_sign_status, width: 22 },
  { header: '客户电子签状态', value: (r) => SIGN_STATUS_LABELS[r.customer_sign_status] || r.customer_sign_status, width: 22 },
  { header: '物流签署时间', value: (r) => dateTime(r.logistics_sign_time), width: 18 },
  { header: '客户签署时间', value: (r) => dateTime(r.customer_sign_time), width: 18 },
  { header: '任务状态', value: (r) => TASK_STATUS_LABELS[r.task_status] || text(r.task_status), width: 14 },
  { header: '创建时间', value: (r) => dateTime(r.create_time), width: 18 },
];

function isUngrouped(q) {
  const value = q.ungrouped;
  return value === '1' || value === 1 || value === true || value === 'true';
}

async function recordsForVins(vins) {
  if (!vins.length) return [];
  const { whereSql, params } = esignWhere({});
  const placeholders = vins.map(() => '?').join(',');
  return query(
    `${ESIGN_SELECT}
     ${whereSql}
       AND e.vin IN (${placeholders})
     ORDER BY (e.vin IS NULL), e.vin, e.id ASC`,
    [...params, ...vins]
  );
}

/** 台账列表：默认按 VIN 一行；ungrouped=1 时仍按电子签记录返回（详情用） */
const listEsigns = wrap(async (req, res) => {
  const q = esignQuery(req);
  const { page, size, offset } = pageOf(q);
  const { whereSql, params } = esignWhere(q);

  if (isUngrouped(q)) {
    const totalRows = await query(
      `SELECT COUNT(*) AS n FROM esign_record e LEFT JOIN shipping_task t ON t.id = e.task_id ${whereSql}`,
      params
    );
    const list = await query(
      `${ESIGN_SELECT}
       ${whereSql}
       ORDER BY (e.vin IS NULL), e.vin, e.id ASC
       LIMIT ? OFFSET ?`,
      [...params, size, offset]
    );
    ok(res, pageData(list, Number(totalRows[0].n), page, size));
    return;
  }

  const totalRows = await query(
    `SELECT COUNT(*) AS n FROM (
       SELECT e.vin FROM esign_record e LEFT JOIN shipping_task t ON t.id = e.task_id
       ${whereSql} GROUP BY e.vin
     ) grouped`,
    params
  );
  const vinRows = await query(
    `SELECT e.vin FROM esign_record e LEFT JOIN shipping_task t ON t.id = e.task_id
     ${whereSql}
     GROUP BY e.vin
     ORDER BY (e.vin IS NULL), e.vin ASC
     LIMIT ? OFFSET ?`,
    [...params, size, offset]
  );
  const vins = vinRows.map((row) => row.vin);
  const records = await recordsForVins(vins);
  const byVin = groupEsignRowsByVin(records);
  const order = new Map(vins.map((vin, index) => [vin, index]));
  byVin.sort((a, b) => (order.get(a.vin) ?? 0) - (order.get(b.vin) ?? 0));
  ok(res, pageData(byVin, Number(totalRows[0].n), page, size));
});

/** 导出：按当前筛选条件导出全部（不分页） */
const exportEsigns = wrap(async (req, res) => {
  const { whereSql, params } = esignWhere(esignQuery(req));
  const vinRows = await query(
    `SELECT e.vin FROM esign_record e LEFT JOIN shipping_task t ON t.id = e.task_id
     ${whereSql}
     GROUP BY e.vin
     ORDER BY (e.vin IS NULL), e.vin ASC
     LIMIT 50000`,
    params
  );
  const records = await recordsForVins(vinRows.map((row) => row.vin));
  const rows = groupEsignRowsByVin(records);
  sendXlsx(res, { prefix: '电子签台账', sheetName: '电子签', columns: ESIGN_EXPORT_COLUMNS, rows });
});

/** 当前台账可见电子签里的承运商名称（去重，不含空值），给筛选下拉 */
router.get('/party-carriers', wrap(async (_req, res) => {
  const { whereSql, params } = esignWhere({});
  const rows = await query(
    `SELECT DISTINCT e.party_carrier AS name
       FROM esign_record e
       LEFT JOIN shipping_task t ON t.id = e.task_id
      ${whereSql}
        AND e.party_carrier IS NOT NULL
        AND TRIM(e.party_carrier) <> ''
      ORDER BY e.party_carrier`,
    params
  );
  ok(res, rows.map((row) => String(row.name).trim()).filter(Boolean));
}));

/** 一台车的全部电子签流转，按时间从早到晚 */
router.get('/flow', wrap(async (req, res) => {
  const vin = String(req.query.vin ?? '').trim();
  if (!vin) throw errParam('VIN 必填');
  const rows = await query(
    `SELECT f.id, f.vin, f.esign_id, f.sign_status, f.event_time,
            e.party_customer, e.sign_party, e.sign_type, e.sign_status AS record_status
       FROM esign_flow f
       LEFT JOIN esign_record e
         ON e.esign_id = f.esign_id AND e.vin = f.vin AND e.deleted = 0
      WHERE f.vin = ?
      ORDER BY f.id`,
    [vin]
  );
  ok(res, rows);
}));

router.get('/', listEsigns);
router.post('/queryPage', listEsigns);
router.get('/export', exportEsigns);
router.post('/export', exportEsigns);

module.exports = router;
