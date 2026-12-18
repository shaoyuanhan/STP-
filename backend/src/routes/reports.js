/**
 * 发运报表。准点情况沿用 taskEstimate 的查询时规则，不另存状态。
 * 发运总量与任务状态按出库月 outbound_date，没有出库时间的任务不进这两类统计。
 * 承运商考核（/carriers 及导出）按到达月 arrive_time 归属，跨月任务记入到达当月。
 * 台数 = 车辆明细 VIN 条数，运单数 = 任务数。
 * 准点、晚点、超时在途和已到达共用。准点率只拿已到达的准点数除以已到达运单数。
 */
const { Router } = require('express');
const { query } = require('../db');
const { wrap, ok, errParam } = require('../helpers');
const { sendXlsx } = require('../exporter');
const { verifyToken } = require('../services/security');
const { loadAccess, applyTaskScope, requirePerm } = require('../services/access');
const { shanghaiNowText, timelinessSql } = require('../services/taskEstimate');

const router = Router();

const TASK_STATUS_ORDER = [
  'WAIT_DISPATCH', 'DISPATCHED', 'CARRIER_ACCEPTED', 'PICKED', 'OUTBOUND',
  'IN_TRANSIT', 'ARRIVED', 'FINISHED', 'CANCELLED',
];

async function accessOf(req) {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const payload = verifyToken(token);
  if (!payload?.sub || payload.type === 'DRIVER') return null;
  return loadAccess(payload.sub);
}

function yearRange(year) {
  if (!/^\d{4}$/.test(String(year || ''))) throw errParam('年份不正确');
  const y = Number(year);
  return [`${y}-01-01 00:00:00`, `${y + 1}-01-01 00:00:00`];
}

function monthRange(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) throw errParam('月份不正确');
  const [y, m] = month.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01-01 00:00:00` : `${y}-${String(m + 1).padStart(2, '0')}-01 00:00:00`;
  return [`${month}-01 00:00:00`, next];
}

function num(value) {
  return Number(value) || 0;
}

function rateText(onTime, arrived) {
  if (!arrived) return null;
  return `${((onTime / arrived) * 100).toFixed(1)}%`;
}

/** 已发运月份口径：CRM 整车单看 outbound_date；手工单/试用车/验证车不经 WMS 出库，进入在途及之后看 ship_time */
const SHIPPED_AT_SQL = "COALESCE(t.outbound_date, CASE WHEN (t.task_source = 'MANUAL' OR t.task_type IN ('TRIAL','VALIDATION')) AND t.status IN ('IN_TRANSIT','ARRIVED','FINISHED') THEN t.ship_time END)";

/** 已发运任务 + 查询时准点情况 + VIN 条数 */
function factsSql(nowText, whereSql) {
  return `
    SELECT t.id, t.carrier_id, t.status, DATE_FORMAT(${SHIPPED_AT_SQL}, '%Y-%m') AS ym,
           ${timelinessSql(nowText)} AS timeliness,
           (SELECT COUNT(*) FROM shipping_task_vehicle v WHERE v.task_id = t.id AND v.deleted = 0) AS vins
      FROM shipping_task t
     WHERE ${whereSql}`;
}

function countOf(rows, match) {
  return rows.reduce((sum, row) => {
    if (!match(row)) return sum;
    sum.tasks += 1;
    sum.vins += num(row.vins);
    return sum;
  }, { tasks: 0, vins: 0 });
}

router.get('/overview', wrap(async (req, res) => {
  const month = String(req.query.month || shanghaiNowText().slice(0, 7));
  const [start, end] = monthRange(month);
  const nowText = shanghaiNowText();
  const where = ['t.deleted = 0', `${SHIPPED_AT_SQL} IS NOT NULL`, `${SHIPPED_AT_SQL} >= ?`, `${SHIPPED_AT_SQL} < ?`];
  const params = [start, end];
  applyTaskScope(where, params, await requirePerm(req, 'reports:view'));
  const rows = await query(
    `SELECT facts.status, facts.timeliness, facts.vins
       FROM (${factsSql(nowText, where.join(' AND '))}) facts`,
    params,
  );
  const total = countOf(rows, () => true);
  const punctual = countOf(rows, (row) => row.timeliness === 'PUNCTUAL');
  const withinGrace = countOf(rows, (row) => row.timeliness === 'WITHIN_GRACE');
  const overGrace = countOf(rows, (row) => row.timeliness === 'OVER_GRACE');
  const summary = {
    month,
    total_tasks: total.tasks,
    total_vins: total.vins,
    punctual_tasks: punctual.tasks,
    punctual_vins: punctual.vins,
    within_grace_tasks: withinGrace.tasks,
    within_grace_vins: withinGrace.vins,
    over_grace_tasks: overGrace.tasks,
    over_grace_vins: overGrace.vins,
  };
  const byStatus = new Map();
  for (const row of rows) {
    const hit = byStatus.get(row.status) || { tasks: 0, vins: 0 };
    hit.tasks += 1;
    hit.vins += num(row.vins);
    byStatus.set(row.status, hit);
  }
  const statuses = TASK_STATUS_ORDER.map((status) => ({
    status,
    tasks: byStatus.get(status)?.tasks || 0,
    vins: byStatus.get(status)?.vins || 0,
  }));
  ok(res, { month, summary, statuses });
}));

router.get('/shipping', wrap(async (req, res) => {
  const year = String(req.query.year || shanghaiNowText().slice(0, 4));
  const [start, end] = yearRange(year);
  const nowText = shanghaiNowText();
  const where = ['t.deleted = 0', `${SHIPPED_AT_SQL} IS NOT NULL`, `${SHIPPED_AT_SQL} >= ?`, `${SHIPPED_AT_SQL} < ?`];
  const params = [start, end];
  applyTaskScope(where, params, await requirePerm(req, 'reports:view'));
  const rows = await query(
    `SELECT ym,
            COUNT(*) AS total_tasks,
            COALESCE(SUM(vins), 0) AS total_vins,
            SUM(timeliness = 'PUNCTUAL') AS normal_tasks,
            COALESCE(SUM(CASE WHEN timeliness = 'PUNCTUAL' THEN vins ELSE 0 END), 0) AS normal_vins,
            SUM(timeliness IN ('WITHIN_GRACE','OVER_GRACE')) AS abnormal_tasks,
            COALESCE(SUM(CASE WHEN timeliness IN ('WITHIN_GRACE','OVER_GRACE') THEN vins ELSE 0 END), 0) AS abnormal_vins
       FROM (${factsSql(nowText, where.join(' AND '))}) facts
      GROUP BY ym`,
    params,
  );
  const byMonth = new Map(rows.map((row) => [row.ym, row]));
  const list = [];
  for (let month = 1; month <= 12; month += 1) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    const row = byMonth.get(key);
    list.push({
      month: key,
      total_tasks: num(row?.total_tasks),
      total_vins: num(row?.total_vins),
      normal_tasks: num(row?.normal_tasks),
      normal_vins: num(row?.normal_vins),
      abnormal_tasks: num(row?.abnormal_tasks),
      abnormal_vins: num(row?.abnormal_vins),
    });
  }
  ok(res, { year, list });
}));

router.get('/status', wrap(async (req, res) => {
  const month = String(req.query.month || shanghaiNowText().slice(0, 7));
  const [start, end] = monthRange(month);
  const nowText = shanghaiNowText();
  const where = ['t.deleted = 0', `${SHIPPED_AT_SQL} IS NOT NULL`, `${SHIPPED_AT_SQL} >= ?`, `${SHIPPED_AT_SQL} < ?`];
  const params = [start, end];
  applyTaskScope(where, params, await requirePerm(req, 'reports:view'));
  const rows = await query(
    `SELECT status,
            COUNT(*) AS tasks,
            COALESCE(SUM(vins), 0) AS vins
       FROM (${factsSql(nowText, where.join(' AND '))}) facts
      GROUP BY status`,
    params,
  );
  const byStatus = new Map(rows.map((row) => [row.status, row]));
  const list = TASK_STATUS_ORDER.map((status) => ({
    status,
    tasks: num(byStatus.get(status)?.tasks),
    vins: num(byStatus.get(status)?.vins),
  }));
  ok(res, { month, list });
}));

async function carrierRows(req) {
  const month = String(req.query.month || shanghaiNowText().slice(0, 7));
  const [start, end] = monthRange(month);
  const nowText = shanghaiNowText();
  const where = [
    't.deleted = 0',
    't.arrive_time IS NOT NULL',
    't.arrive_time >= ?',
    't.arrive_time < ?',
    "t.status IN ('ARRIVED','FINISHED')",
  ];
  const params = [start, end];
  applyTaskScope(where, params, await accessOf(req));
  const rows = await query(
    `SELECT facts.carrier_id,
            COALESCE(c.carrier_name, '未分配承运商') AS carrier_name,
            COUNT(*) AS task_count,
            SUM(facts.timeliness = 'PUNCTUAL') AS on_time_count,
            SUM(facts.timeliness = 'WITHIN_GRACE') AS within_grace_count,
            SUM(facts.timeliness = 'OVER_GRACE') AS over_grace_count
       FROM (${factsSql(nowText, where.join(' AND '))}) facts
       LEFT JOIN carrier c ON c.id = facts.carrier_id AND c.deleted = 0
      GROUP BY facts.carrier_id, c.carrier_name
      ORDER BY carrier_name, facts.carrier_id`,
    params,
  );
  return {
    month,
    list: rows.map((row) => {
      const onTime = num(row.on_time_count);
      const arrived = num(row.task_count);
      return {
        carrier_id: row.carrier_id == null ? null : Number(row.carrier_id),
        carrier_name: row.carrier_name,
        task_count: arrived,
        on_time_count: onTime,
        within_grace_count: num(row.within_grace_count),
        over_grace_count: num(row.over_grace_count),
        on_time_rate: rateText(onTime, arrived),
      };
    }),
  };
}

router.get('/carriers', wrap(async (req, res) => {
  await requirePerm(req, 'reports:view');
  ok(res, await carrierRows(req));
}));

router.get('/carriers/export', wrap(async (req, res) => {
  await requirePerm(req, 'reports:export');
  const data = await carrierRows(req);
  sendXlsx(res, {
    prefix: '承运商考核',
    sheetName: '承运商考核',
    columns: [
      { header: '承运商', value: (row) => row.carrier_name, width: 24 },
      { header: '到达', value: (row) => row.task_count, type: 'number', width: 12 },
      { header: '准点', value: (row) => row.on_time_count, type: 'number', width: 12 },
      { header: '晚点', value: (row) => row.within_grace_count, type: 'number', width: 12 },
      { header: '超时', value: (row) => row.over_grace_count, type: 'number', width: 12 },
      { header: '准点率', value: (row) => row.on_time_rate || '-', width: 12 },
    ],
    rows: data.list,
  });
}));

/**
 * 运单月报。不传月份时返回每个有数据的月份。
 * 发运和任务状态只看出库月，承运商考核只看到达月。
 * 在途对照当前时间的晚点、超时不进考核列。
 */
async function waybillRows(req) {
  const rawMonth = String(req.query.month || '').trim();
  const month = rawMonth ? rawMonth : '';
  const range = month ? monthRange(month) : null;
  const code = timelinessSql(shanghaiNowText());
  const where = ['t.deleted = 0'];
  const params = [];
  applyTaskScope(where, params, await accessOf(req));
  const scope = where.join(' AND ');
  const outboundWhere = [`${scope}`, `${SHIPPED_AT_SQL} IS NOT NULL`];
  const outboundParams = [...params];
  const arriveWhere = [`${scope}`, 't.arrive_time IS NOT NULL'];
  const arriveParams = [...params];
  if (range) {
    outboundWhere.push(`${SHIPPED_AT_SQL} >= ?`, `${SHIPPED_AT_SQL} < ?`);
    outboundParams.push(...range);
    arriveWhere.push('t.arrive_time >= ?', 't.arrive_time < ?');
    arriveParams.push(...range);
  }
  const shippedRows = await query(
    `SELECT DATE_FORMAT(${SHIPPED_AT_SQL}, '%Y-%m') AS ym,
            COUNT(*) AS shipped,
            SUM(t.status = 'WAIT_DISPATCH') AS wait_dispatch,
            SUM(t.status = 'DISPATCHED') AS dispatched,
            SUM(t.status = 'CARRIER_ACCEPTED') AS carrier_accepted,
            SUM(t.status = 'PICKED') AS picked,
            SUM(t.status = 'OUTBOUND') AS outbound,
            SUM(t.status = 'IN_TRANSIT') AS in_transit,
            SUM(t.status = 'ARRIVED') AS arrived,
            SUM(t.status = 'FINISHED') AS finished,
            SUM(t.status = 'CANCELLED') AS cancelled
       FROM shipping_task t
      WHERE ${outboundWhere.join(' AND ')}
      GROUP BY ym`,
    outboundParams,
  );
  const arrivedRows = await query(
    `SELECT DATE_FORMAT(t.arrive_time, '%Y-%m') AS ym,
            SUM(t.status IN ('ARRIVED','FINISHED') AND (${code}) = 'PUNCTUAL') AS punctual,
            SUM(t.status IN ('ARRIVED','FINISHED') AND (${code}) = 'WITHIN_GRACE') AS late,
            SUM(t.status IN ('ARRIVED','FINISHED') AND (${code}) = 'OVER_GRACE') AS overdue,
            SUM(t.status IN ('ARRIVED','FINISHED')) AS arrived_total
       FROM shipping_task t
      WHERE ${arriveWhere.join(' AND ')}
      GROUP BY ym`,
    arriveParams,
  );
  const shippedByMonth = new Map(shippedRows.map((item) => [item.ym, item]));
  const arrivedByMonth = new Map(arrivedRows.map((item) => [item.ym, item]));
  const months = [...new Set([...shippedByMonth.keys(), ...arrivedByMonth.keys()])]
    .filter(Boolean)
    .sort((a, b) => String(b).localeCompare(String(a)));
  const list = months.map((ym) => {
    const shipped = shippedByMonth.get(ym);
    const arrived = arrivedByMonth.get(ym);
    const punctual = num(arrived?.punctual);
    const arrivedTotal = num(arrived?.arrived_total);
    return {
      month: ym,
      shipped: num(shipped?.shipped),
      wait_dispatch: num(shipped?.wait_dispatch),
      dispatched: num(shipped?.dispatched),
      carrier_accepted: num(shipped?.carrier_accepted),
      picked: num(shipped?.picked),
      outbound: num(shipped?.outbound),
      in_transit: num(shipped?.in_transit),
      arrived: num(shipped?.arrived),
      finished: num(shipped?.finished),
      cancelled: num(shipped?.cancelled),
      punctual,
      within_grace: num(arrived?.late),
      over_grace: num(arrived?.overdue),
      arrived_total: arrivedTotal,
      on_time_rate: rateText(punctual, arrivedTotal),
    };
  });
  return { month: month || null, list };
}

router.get('/waybills', wrap(async (req, res) => {
  await requirePerm(req, 'reports:view');
  ok(res, await waybillRows(req));
}));

router.get('/waybills/export', wrap(async (req, res) => {
  await requirePerm(req, 'reports:export');
  const data = await waybillRows(req);
  sendXlsx(res, {
    prefix: '运单月报',
    sheetName: '运单月报',
    columns: [
      { header: '月份', value: (row) => row.month, width: 12 },
      { header: '发运', value: (row) => row.shipped, type: 'number', width: 10 },
      { header: '待派单', value: (row) => row.wait_dispatch, type: 'number', width: 10 },
      { header: '已派单', value: (row) => row.dispatched, type: 'number', width: 10 },
      { header: '承运商已接单', value: (row) => row.carrier_accepted, type: 'number', width: 14 },
      { header: '已提车', value: (row) => row.picked, type: 'number', width: 10 },
      { header: '已出库', value: (row) => row.outbound, type: 'number', width: 10 },
      { header: '在途', value: (row) => row.in_transit, type: 'number', width: 10 },
      { header: '已到达', value: (row) => row.arrived, type: 'number', width: 10 },
      { header: '已完结', value: (row) => row.finished, type: 'number', width: 10 },
      { header: '已取消', value: (row) => row.cancelled, type: 'number', width: 10 },
      { header: '准点', value: (row) => row.punctual, type: 'number', width: 10 },
      { header: '晚点', value: (row) => row.within_grace, type: 'number', width: 10 },
      { header: '超时', value: (row) => row.over_grace, type: 'number', width: 10 },
      { header: '准点率', value: (row) => row.on_time_rate || '-', width: 12 },
    ],
    rows: data.list,
  });
}));

module.exports = router;
