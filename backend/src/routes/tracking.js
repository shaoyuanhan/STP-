/**
 * 运输调度 - 在途监控（契约 5.5）
 * 列表：scope=transit（默认）仅「在途」任务；scope=history 已完结任务的历史轨迹
 *       含最近一条位置信息与 VIN/车型
 * 详情：task + statusLogs + tracks（时间升序）
 */
const { Router } = require('express');
const { query } = require('../db');
const { wrap, ok, errNotFound, errParam, errBiz, pageOf, pageData, queryOf, applyTaskScope: applyTypeScope } = require('../helpers');
const { pullTrackingOnce } = require('../services/trackingSync');
const { shanghaiNowText, timelinessSql } = require('../services/taskEstimate');
const { timelinessSnapshot } = require('../services/timelinessSnapshot');
const { requirePerm } = require('../services/access');

const router = Router();

/** 子页面范围 → 任务状态（transit 在途监控 / history 运输完成：已到达+已完结） */
const SCOPE_STATUSES = {
  transit: ['IN_TRANSIT'],
  history: ['ARRIVED', 'FINISHED'],
};
const TRACKING_QUERY_ALIASES = {
  taskNo: 'task_no',
  applyNo: 'apply_no',
  orderNo: 'order_no',
  transportNo: 'transport_no',
  customerName: 'customer_name',
  carrierId: 'carrier_id',
  taskType: 'task_type',
};

/**
 * 每单最近一次位置：按上报时间取最新，同刻多条再取最大 id。
 * 异常线路以「最近一次上报距今是否超过 1 小时」判定，不能只看自增 id。
 */
const LATEST_TRACK_JOIN = `LEFT JOIN (
       SELECT tr.task_id, MAX(tr.id) AS max_id
       FROM transport_track tr
       INNER JOIN (
         SELECT task_id, MAX(report_time) AS report_time
         FROM transport_track
         WHERE deleted = 0
         GROUP BY task_id
       ) latest ON latest.task_id = tr.task_id AND latest.report_time = tr.report_time
       WHERE tr.deleted = 0
       GROUP BY tr.task_id
     ) lm ON lm.task_id = t.id
     LEFT JOIN transport_track tr ON tr.id = lm.max_id`;

/** 列表公共 SELECT 片段（一台任务可挂多 VIN，与电子签一签多 VIN 同口径） */
const LIST_FIELDS = `t.id, t.task_no, t.order_no, t.apply_no, t.customer_name, t.status,
            t.task_source, t.task_type, t.ship_location, t.delivery_address, t.plan_freight, t.mileage, t.route_mileage, t.endpoints_changed,
            t.plan_pickup_date, t.ship_time,
            t.outbound_date, t.arrive_time, t.finish_time, t.create_time, t.version,
            (SELECT GROUP_CONCAT(v.vin ORDER BY v.id SEPARATOR '、') FROM shipping_task_vehicle v WHERE v.task_id = t.id AND v.deleted = 0) AS vins,
            (SELECT GROUP_CONCAT(v.vehicle_model ORDER BY v.id SEPARATOR '、') FROM shipping_task_vehicle v WHERE v.task_id = t.id AND v.deleted = 0) AS vehicle_models,
            c.carrier_name, d.driver_name, d.phone AS driver_phone,
            tr.transport_no, tr.location_desc, tr.longitude, tr.latitude, tr.speed, tr.report_time`;

function listFields(nowText) {
  return `${LIST_FIELDS},
            ${timelinessSql(nowText)} AS timeliness`;
}

/** 列表行收拢最近一条位置为 latest_track（无回传时为 null） */
function withLatestTrack(row) {
  const { transport_no, location_desc, longitude, latitude, speed, report_time, ...rest } = row;
  return {
    ...rest,
    latest_track: report_time
      ? { transport_no: transport_no ?? null, location_desc, longitude, latitude, speed, report_time }
      : null,
  };
}

/** 列表与 counts 共用的筛选条件，保证角标与列表同口径 */
function taskFiltersOf(q, req) {
  const {
    task_no = '', transport_no = '', apply_no = '', order_no = '', customer_name = '', carrier_id = '', vin = '', task_type = '',
  } = q;
  const where = [];
  const params = [];
  if (task_type) {
    if (!['DELIVERY', 'TRIAL', 'VALIDATION'].includes(task_type)) throw errParam('业务类型筛选值不正确');
    where.push('t.task_type = ?');
    params.push(task_type);
  }
  if (task_no) where.push('t.task_no LIKE ?'), params.push(`%${task_no}%`);
  if (apply_no) where.push('t.apply_no LIKE ?'), params.push(`%${apply_no}%`);
  if (order_no) where.push('t.order_no LIKE ?'), params.push(`%${order_no}%`);
  if (customer_name) where.push('t.customer_name LIKE ?'), params.push(`%${customer_name}%`);
  if (carrier_id) where.push('t.carrier_id = ?'), params.push(Number(carrier_id));
  if (vin) {
    where.push('EXISTS (SELECT 1 FROM shipping_task_vehicle v WHERE v.task_id = t.id AND v.deleted = 0 AND v.vin LIKE ?)');
    params.push(`%${vin}%`);
  }
  if (transport_no) {
    where.push('EXISTS (SELECT 1 FROM transport_track tr WHERE tr.task_id = t.id AND tr.deleted = 0 AND tr.transport_no LIKE ?)');
    params.push(`%${transport_no}%`);
  }
  applyTypeScope(req, where, params, 't');
  return { where, params };
}

/** 在途 / 已完结任务列表（scope 区分） */
const listTrackingTasks = wrap(async (req, res) => {
  await requirePerm(req, 'tracking:view');
  const q = queryOf(req, TRACKING_QUERY_ALIASES);
  const { page, size, offset } = pageOf(q);
  const scope = String(q.scope ?? 'transit').trim() || 'transit';
  const statuses = SCOPE_STATUSES[scope];
  if (!statuses) throw errParam('scope 仅支持 transit（在途）或 history（运输完成）');

  const filters = taskFiltersOf(q, req);
  const where = [`t.deleted = 0`, `t.status IN (${statuses.map(() => '?').join(',')})`, ...filters.where];
  const params = [...statuses, ...filters.params];
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const nowText = shanghaiNowText();
  /** 已到达单无 finish_time，以到达时间兜底参与倒序 */
  const orderSql = scope === 'history'
    ? 'ORDER BY COALESCE(t.finish_time, t.arrive_time) DESC, t.id DESC'
    : 'ORDER BY t.create_time DESC, t.id DESC';

  const totalRows = await query(`SELECT COUNT(*) AS n FROM shipping_task t ${whereSql}`, params);
  const list = await query(
    `SELECT ${listFields(nowText)}
     FROM shipping_task t
     LEFT JOIN carrier c ON c.id = t.carrier_id
     LEFT JOIN driver d ON d.id = t.driver_id
     ${LATEST_TRACK_JOIN}
     ${whereSql}
     ${orderSql}
     LIMIT ? OFFSET ?`,
    [...params, size, offset]
  );
  ok(res, pageData(list.map(withLatestTrack), Number(totalRows[0].n), page, size));
});

/** 已出库、在途的准点 / 晚点 / 超时。已到达、已完结不计入。 */
router.get('/timeliness', wrap(async (req, res) => {
  await requirePerm(req, 'tracking:view');
  const snap = await timelinessSnapshot();
  ok(res, {
    punctual: snap.transit.punctual,
    within_grace: snap.transit.within_grace,
    over_grace: snap.transit.over_grace,
  });
}));

/** 各视角运单数（随筛选联动，与列表共用筛选口径），页签角标展示用 */
router.get('/counts', wrap(async (req, res) => {
  await requirePerm(req, 'tracking:view');
  const q = queryOf(req, TRACKING_QUERY_ALIASES);
  const filters = taskFiltersOf(q, req);
  const statuses = [...new Set([...SCOPE_STATUSES.transit, ...SCOPE_STATUSES.history])];
  const rows = await query(
    `SELECT t.status, COUNT(*) AS n FROM shipping_task t
     WHERE t.deleted = 0 AND t.status IN (${statuses.map(() => '?').join(',')}) ${filters.where.length ? `AND ${filters.where.join(' AND ')}` : ''}
     GROUP BY t.status`,
    [...statuses, ...filters.params]
  );
  const byStatus = new Map(rows.map((row) => [row.status, Number(row.n)]));
  const counts = {};
  for (const [key, list] of Object.entries(SCOPE_STATUSES)) {
    counts[key] = list.reduce((sum, status) => sum + (byStatus.get(status) ?? 0), 0);
  }
  ok(res, counts);
}));

router.get('/tasks', listTrackingTasks);
router.post('/tasks/queryPage', listTrackingTasks);

/** 总览轨迹降采样上限：全国视图无需每一条回传点 */
const OVERVIEW_MAX_POINTS = 60;

/** 等距抽取轨迹点，保留首尾 */
function simplifyPoints(list) {
  if (list.length <= OVERVIEW_MAX_POINTS) return list;
  const step = (list.length - 1) / (OVERVIEW_MAX_POINTS - 1);
  const out = [];
  for (let i = 0; i < OVERVIEW_MAX_POINTS; i++) out.push(list[Math.round(i * step)]);
  return out;
}

/**
 * 全国态势总览：一次返回范围内全部运单 + 各自轨迹折线（已降采样）
 * 供「全国态势」页做全国地图、聚合气泡与省份热力，避免前端逐单拉详情
 */
router.get('/overview', wrap(async (req, res) => {
  await requirePerm(req, 'tracking:view');
  const scope = String(req.query.scope ?? 'transit').trim() || 'transit';
  const statuses = SCOPE_STATUSES[scope];
  if (!statuses) throw errParam('scope 仅支持 transit（在途）或 history（运输完成）');

  const orderSql = scope === 'history'
    ? 'ORDER BY COALESCE(t.finish_time, t.arrive_time) DESC, t.id DESC'
    : 'ORDER BY t.create_time DESC, t.id DESC';

  const overviewWhere = ['t.deleted = 0', `t.status IN (${statuses.map(() => '?').join(',')})`];
  const overviewParams = [...statuses];
  applyTypeScope(req, overviewWhere, overviewParams, 't');
  const rows = await query(
    `SELECT ${listFields(shanghaiNowText())}
     FROM shipping_task t
     LEFT JOIN carrier c ON c.id = t.carrier_id
     LEFT JOIN driver d ON d.id = t.driver_id
     ${LATEST_TRACK_JOIN}
     WHERE ${overviewWhere.join(' AND ')}
     ${orderSql}
     LIMIT 300`,
    overviewParams
  );

  if (!rows.length) return ok(res, { scope, tasks: [] });

  const ids = rows.map((row) => row.id);
  const tracks = await query(
    `SELECT task_id, longitude, latitude, location_desc, speed, report_time
     FROM transport_track
     WHERE deleted = 0 AND task_id IN (${ids.map(() => '?').join(',')})
     ORDER BY task_id, report_time, id`,
    ids
  );

  const grouped = new Map();
  for (const track of tracks) {
    if (!grouped.has(track.task_id)) grouped.set(track.task_id, []);
    grouped.get(track.task_id).push(track);
  }

  const tasks = rows.map((row) => {
    const points = simplifyPoints(grouped.get(row.id) || [])
      .filter((t) => Number.isFinite(Number(t.longitude)) && Number.isFinite(Number(t.latitude)))
      .map((t) => [Number(t.longitude), Number(t.latitude)]);
    return { ...withLatestTrack(row), points };
  });

  ok(res, { scope, tasks });
}));

/** 运单详情：运单信息 + 运输节点 + 位置轨迹（时间升序），在途与历史轨迹共用 */
router.get('/tasks/:id', wrap(async (req, res) => {
  await requirePerm(req, 'tracking:view');
  const id = Number(req.params.id);
  const nowText = shanghaiNowText();
  const detailWhere = ['t.id = ?', 't.deleted = 0'];
  const detailParams = [id];
  applyTypeScope(req, detailWhere, detailParams, 't');
  const [task] = await query(
    `SELECT t.*, c.carrier_name, d.driver_name, d.phone AS driver_phone,
            (SELECT GROUP_CONCAT(v.vin ORDER BY v.id SEPARATOR '、') FROM shipping_task_vehicle v WHERE v.task_id = t.id AND v.deleted = 0) AS vins,
            (SELECT GROUP_CONCAT(v.vehicle_model ORDER BY v.id SEPARATOR '、') FROM shipping_task_vehicle v WHERE v.task_id = t.id AND v.deleted = 0) AS vehicle_models,
            ${timelinessSql(nowText)} AS timeliness
     FROM shipping_task t
     LEFT JOIN carrier c ON c.id = t.carrier_id
     LEFT JOIN driver d ON d.id = t.driver_id
     WHERE ${detailWhere.join(' AND ')}`,
    detailParams
  );
  if (!task) throw errNotFound('运单不存在');

  const [statusLogs, tracks] = await Promise.all([
    query('SELECT * FROM task_status_log WHERE task_id = ? AND deleted = 0 ORDER BY create_time, id', [id]),
    query('SELECT * FROM transport_track WHERE task_id = ? AND deleted = 0 ORDER BY report_time, id', [id]),
  ]);
  ok(res, { task, statusLogs, tracks });
}));

/** 手动触发一次在途点位拉取（联调/演示用，需 PORTAL_DEV_TOOLS=1） */
router.post('/pull', wrap(async (req, res) => {
  await requirePerm(req, 'tracking:view');
  if ((process.env.PORTAL_DEV_TOOLS || '1') !== '1') throw errBiz('演示工具未开启');
  const { from, to } = req.query;
  const result = await pullTrackingOnce({ from: from || undefined, to: to || undefined });
  ok(res, result, result.message);
}));

module.exports = router;
