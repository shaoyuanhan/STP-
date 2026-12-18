/**
 * 工作台统计（契约 5.1：结构自定，前端适配）
 * 输出：各状态任务数、今日新增、待对账笔数/金额、在途数、电子签待签署数、合作中承运商/启用司机数
 */
const { Router } = require('express');
const { query } = require('../db');
const { wrap, ok, applyTaskScope, dataScopeOf } = require('../helpers');
const { requirePerm } = require('../services/access');

const router = Router();

// 任务状态全集（保证每个状态都有计数，前端可直接遍历渲染）
const TASK_STATUSES = [
  'WAIT_DISPATCH', 'DISPATCHED', 'CARRIER_ACCEPTED', 'PICKED',
  'OUTBOUND', 'IN_TRANSIT', 'ARRIVED', 'FINISHED', 'CANCELLED',
];

router.get('/', wrap(async (req, res) => {
  await requirePerm(req, 'dashboard:view');
  const taskWhere = ['deleted = 0'];
  const taskParams = [];
  applyTaskScope(req, taskWhere, taskParams, '');
  const taskSql = taskWhere.join(' AND ');

  const billWhere = ['f.deleted = 0', 'f.reconcile_status = 0'];
  const billParams = [];
  applyTaskScope(req, billWhere, billParams, 't');

  const scope = dataScopeOf(req);
  const noEsignScope = scope === 'TRIAL_ONLY' || scope === 'VALIDATION_ONLY';
  const esignWhere = [
    'e.deleted = 0',
    "e.sign_status NOT IN ('已完成签署','深向-物流:已完成签署','已过期/已废弃')",
    "(t.id IS NULL OR t.status NOT IN ('CANCELLED','ABNORMAL_END'))",
  ];
  const esignParams = [];
  if (!noEsignScope) applyTaskScope(req, esignWhere, esignParams, 't');

  const [statusRows, todayRows, billRows, esignRows, carrierRows, driverRows] = await Promise.all([
    query(`SELECT status, COUNT(*) AS n FROM shipping_task WHERE ${taskSql} GROUP BY status`, taskParams),
    query(`SELECT COUNT(*) AS n FROM shipping_task WHERE ${taskSql} AND create_time >= CURDATE()`, taskParams),
    query(
      `SELECT COUNT(*) AS n,
              COALESCE(SUM(COALESCE(f.pending_freight, f.carrier_reported_freight, f.actual_calc_freight, f.stp_plan_freight, f.plan_freight, f.upstream_plan_freight, 0)), 0) AS amount
         FROM freight_bill f
         LEFT JOIN shipping_task t ON t.id = f.task_id
        WHERE ${billWhere.join(' AND ')}`,
      billParams,
    ),
    trialOnly
      ? Promise.resolve([{ n: 0 }])
      : query(
        `SELECT COUNT(DISTINCT e.esign_id) AS n FROM esign_record e
           LEFT JOIN shipping_task t ON t.id = e.task_id
          WHERE ${esignWhere.join(' AND ')}`,
        esignParams,
      ),
    query('SELECT COUNT(*) AS n FROM carrier WHERE deleted = 0 AND status = 1'),
    query('SELECT COUNT(*) AS n FROM driver WHERE deleted = 0 AND status = 1'),
  ]);

  // 各状态任务数
  const task = {};
  TASK_STATUSES.forEach((s) => { task[s] = 0; });
  statusRows.forEach((r) => { task[r.status] = Number(r.n); });
  const total = statusRows.reduce((s, r) => s + Number(r.n), 0);

  ok(res, {
    task: { ...task, total },                                    // 各状态任务数 + 总数
    todayNew: Number(todayRows[0].n),                            // 今日新增任务数
    inTransit: task.IN_TRANSIT,                                  // 在途数
    freightPending: {                                            // 待对账笔数/金额
      count: Number(billRows[0].n),
      amount: Number(billRows[0].amount),
    },
    esignWaitSign: Number(esignRows[0].n),                       // 电子签待签署份数（CRM 原文非「已完成签署」即待签署；已取消任务不计；按 esign_id 去重）
    cooperatingCarriers: Number(carrierRows[0].n),              // 合作中承运商数
    enabledDrivers: Number(driverRows[0].n),                    // 启用司机数
  });
}));

module.exports = router;
