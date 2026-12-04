/**
 * 基础数据 - 承运商管理（契约 5.2）
 * 规则：编码 CAR-XXX 系统自动生成且只读；名称去重(A0002)；停用后不可被派单、在途不受影响
 * 全部查询过滤 deleted=0
 */
const { Router } = require('express');
const { query, withTransaction, nextSeq } = require('../db');
const { wrap, ok, errParam, errBiz, errNotFound, pageOf, pageData, queryOf, assertPhone } = require('../helpers');
const { sendXlsx, text, dateTime, phoneText } = require('../exporter');
const { shanghaiNowText, timelinessSql } = require('../services/taskEstimate');
const { logRequestOperation } = require('../services/operationLogger');
const { requireAuth } = require('../services/security');
const { loadAccess, requirePerm, requireAuthAccess } = require('../services/access');
const {
  DEFAULT_CARRIER_ID,
  formatRuleLabel,
  normalizeFreightRules,
  calculateFreightByRules,
  getCarrierFreightRules,
  getDefaultFreightRules,
} = require('../freightCalc');

const router = Router();

function requireFreightRulePerm() {
  return wrap(async (req, res, next) => {
    const access = await loadAccess(req.auth.sub);
    if (!access.permissions.includes('carriers:freight-rules')) {
      throw errBiz('当前角色没有计费标准配置权限');
    }
    req.access = access;
    next();
  });
}

/** 列表与导出共用的筛选条件（名称/编码/联系人/电话/第三方ID/状态） */
function carrierWhere(q) {
  const {
    carrier_name = '', carrier_code = '', contact_person = '', contact_phone = '',
    external_carrier_id = '', status = '',
  } = q;
  const where = ['c.deleted = 0'];
  const params = [];
  const kw = (v) => `%${String(v).trim()}%`;
  if (carrier_name) where.push('c.carrier_name LIKE ?'), params.push(kw(carrier_name));
  if (carrier_code) where.push('c.carrier_code LIKE ?'), params.push(kw(carrier_code));
  if (contact_person) where.push('c.contact_person LIKE ?'), params.push(kw(contact_person));
  if (contact_phone) where.push('c.contact_phone LIKE ?'), params.push(kw(contact_phone));
  if (external_carrier_id) where.push('c.external_carrier_id LIKE ?'), params.push(kw(external_carrier_id));
  if (status !== '' && status !== undefined && status !== null) {
    where.push('c.status = ?');
    params.push(Number(status));
  }
  return { whereSql: `WHERE ${where.join(' AND ')}`, params };
}

/** 在途（已出库/在途）与到达（已到达/已完结）分开汇总，查询时沿用同一套准点规则。 */
function carrierSelect() {
  const code = timelinessSql(shanghaiNowText());
  return `
  SELECT c.*,
         (SELECT COUNT(*)
            FROM driver d
           WHERE d.carrier_id = c.id AND d.deleted = 0 AND d.status = 1) AS driver_count,
         COALESCE(tl.transit_total, 0) AS transit_total,
         COALESCE(tl.transit_late, 0) AS transit_late,
         COALESCE(tl.transit_over, 0) AS transit_over,
         COALESCE(tl.arrived_total, 0) AS arrived_total,
         COALESCE(tl.arrived_punctual, 0) AS arrived_punctual,
         COALESCE(tl.arrived_late, 0) AS arrived_late,
         COALESCE(tl.arrived_over, 0) AS arrived_over,
         CASE
           WHEN COALESCE(tl.arrived_total, 0) = 0 THEN NULL
           ELSE CONCAT(ROUND(COALESCE(tl.arrived_punctual, 0) / tl.arrived_total * 100, 1), '%')
         END AS on_time_rate
    FROM carrier c
    LEFT JOIN (
      SELECT t.carrier_id,
             SUM(t.status IN ('OUTBOUND','IN_TRANSIT')) AS transit_total,
             SUM(t.status IN ('OUTBOUND','IN_TRANSIT') AND (${code}) = 'WITHIN_GRACE') AS transit_late,
             SUM(t.status IN ('OUTBOUND','IN_TRANSIT') AND (${code}) = 'OVER_GRACE') AS transit_over,
             SUM(t.status IN ('ARRIVED','FINISHED')) AS arrived_total,
             SUM(t.status IN ('ARRIVED','FINISHED') AND (${code}) = 'PUNCTUAL') AS arrived_punctual,
             SUM(t.status IN ('ARRIVED','FINISHED') AND (${code}) = 'WITHIN_GRACE') AS arrived_late,
             SUM(t.status IN ('ARRIVED','FINISHED') AND (${code}) = 'OVER_GRACE') AS arrived_over
        FROM shipping_task t
       WHERE t.deleted = 0 AND t.carrier_id IS NOT NULL
       GROUP BY t.carrier_id
    ) tl ON tl.carrier_id = c.id`;
}

/** 导出列（与列表展示一致） */
const CARRIER_EXPORT_COLUMNS = [
  { header: '承运商编码', value: (r) => r.carrier_code, width: 14 },
  { header: '第三方承运商ID', value: (r) => text(r.external_carrier_id), width: 20 },
  { header: '承运商名称', value: (r) => r.carrier_name, width: 28 },
  { header: '联系人', value: (r) => r.contact_person, width: 12 },
  { header: '联系电话', value: (r) => phoneText(r.contact_phone), width: 16 },
  { header: '合作路线', value: (r) => text(r.cooperation_routes), width: 30 },
  { header: '在册司机', value: (r) => Number(r.driver_count) || 0, type: 'number', width: 10 },
  { header: '在途', value: (r) => Number(r.transit_total) || 0, type: 'number', width: 10 },
  { header: '在途晚点', value: (r) => Number(r.transit_late) || 0, type: 'number', width: 12 },
  { header: '在途超时', value: (r) => Number(r.transit_over) || 0, type: 'number', width: 12 },
  { header: '到达准点', value: (r) => Number(r.arrived_punctual) || 0, type: 'number', width: 12 },
  { header: '到达晚点', value: (r) => Number(r.arrived_late) || 0, type: 'number', width: 12 },
  { header: '到达超时', value: (r) => Number(r.arrived_over) || 0, type: 'number', width: 12 },
  { header: '准点率', value: (r) => r.on_time_rate || '-', width: 12 },
  { header: '状态', value: (r) => (Number(r.status) === 1 ? '合作中' : '已停用'), width: 10 },
  { header: '备注', value: (r) => text(r.remark), width: 30 },
  { header: '创建时间', value: (r) => dateTime(r.create_time), width: 20 },
];

const CARRIER_QUERY_ALIASES = {
  carrierName: 'carrier_name',
  carrierCode: 'carrier_code',
  contactPerson: 'contact_person',
  contactPhone: 'contact_phone',
  externalCarrierId: 'external_carrier_id',
};

/** 列表：按字段分项筛选 + 在册（关联且启用的）司机数 */
async function listCarriers(req, res) {
  await requirePerm(req, 'carriers:view');
  const q = queryOf(req, CARRIER_QUERY_ALIASES);
  const { page, size, offset } = pageOf(q);
  const { whereSql, params } = carrierWhere(q);

  const totalRows = await query(`SELECT COUNT(*) AS n FROM carrier c ${whereSql}`, params);
  const list = await query(
    `${carrierSelect()}
     ${whereSql}
     ORDER BY c.create_time DESC, c.id DESC
     LIMIT ? OFFSET ?`,
    [...params, size, offset]
  );
  ok(res, pageData(list, Number(totalRows[0].n), page, size));
}
router.get('/', wrap(listCarriers));
router.post('/queryPage', wrap(listCarriers));

/** 导出：按当前筛选条件导出全部（不分页） */
async function exportCarriers(req, res) {
  await requirePerm(req, 'carriers:export');
  const { whereSql, params } = carrierWhere(queryOf(req, CARRIER_QUERY_ALIASES));
  const rows = await query(
    `${carrierSelect()}
     ${whereSql}
     ORDER BY c.create_time DESC, c.id DESC
     LIMIT 50000`,
    params
  );
  sendXlsx(res, { prefix: '承运商管理', sheetName: '承运商', columns: CARRIER_EXPORT_COLUMNS, rows });
}
router.get('/export', wrap(exportCarriers));
router.post('/export', wrap(exportCarriers));

/** 合作中承运商：返回全部，不分页。纯基础字段，不含准点统计（派单下拉用不到，避免全表算时效）。 */
router.get('/enabled', wrap(async (req, res) => {
  await requireAuthAccess(req);
  const list = await query(
    `SELECT c.*,
            (SELECT COUNT(*) FROM driver d WHERE d.carrier_id = c.id AND d.deleted = 0 AND d.status = 1) AS driver_count
       FROM carrier c
      WHERE c.deleted = 0 AND c.status = 1
      ORDER BY c.create_time DESC, c.id DESC`
  );
  ok(res, list);
}));

function mapFreightRule(r) {
  return {
    id: r.id,
    carrier_id: r.carrier_id,
    min_mileage: Number(r.min_mileage),
    max_mileage: r.max_mileage == null ? null : Number(r.max_mileage),
    unit_price: Number(r.unit_price),
    sort_order: Number(r.sort_order),
    rule_label: formatRuleLabel(r),
  };
}

/** 默认阶梯计费模板 */
router.get('/freight-rules/default', wrap(async (req, res) => {
  await requireAuthAccess(req);
  const rules = await getDefaultFreightRules();
  ok(res, rules.map(mapFreightRule));
}));

/** 保存默认阶梯计费模板（全量覆盖 carrier_id = 0） */
router.put('/freight-rules/default', requireAuth(['ADMIN']), requireFreightRulePerm(), wrap(async (req, res) => {
  const rules = normalizeFreightRules(req.body?.rules ?? []);
  if (!rules.length) throw errParam('默认阶梯计费标准至少保留一个区间');

  await withTransaction(async (conn) => {
    await conn.query('UPDATE carrier_freight_rule SET deleted = 1 WHERE carrier_id = ? AND deleted = 0', [DEFAULT_CARRIER_ID]);
    for (const r of rules) {
      await conn.query(
        `INSERT INTO carrier_freight_rule (carrier_id, min_mileage, max_mileage, unit_price, sort_order, status)
         VALUES (?, ?, ?, ?, ?, 1)`,
        [DEFAULT_CARRIER_ID, r.min_mileage, r.max_mileage, r.unit_price, r.sort_order]
      );
    }
  });

  const saved = await getDefaultFreightRules();
  const mapped = saved.map(mapFreightRule);
  void logRequestOperation(req, {
    bizType: 'DEFAULT_FREIGHT_RULE_SAVE',
    bizName: '默认计费标准变更',
    bizNo: 'DEFAULT',
    operator: req.auth?.name || req.auth?.username || '系统管理员',
    responseBody: mapped,
  });
  ok(res, mapped, '默认计费标准保存成功');
}));

/** 承运商详情：在途与到达的任务号分开列。在途晚点不进到达晚点、超时和准点率。 */
router.get('/:id', wrap(async (req, res) => {
  await requirePerm(req, 'carriers:view');
  const id = Number(req.params.id);
  const [carrier] = await query(`${carrierSelect()} WHERE c.id = ? AND c.deleted = 0`, [id]);
  if (!carrier) throw errNotFound('承运商不存在');
  const code = timelinessSql(shanghaiNowText());
  const tasks = await query(
    `SELECT t.task_no, t.status, ${code} AS timeliness
       FROM shipping_task t
      WHERE t.deleted = 0 AND t.carrier_id = ?
        AND t.status IN ('OUTBOUND','IN_TRANSIT','ARRIVED','FINISHED')
      ORDER BY t.task_no`,
    [id],
  );
  const groups = {
    transit: [],
    transit_late: [],
    transit_over: [],
    arrived_punctual: [],
    arrived_late: [],
    arrived_over: [],
  };
  tasks.forEach((task) => {
    const no = task.task_no;
    if (task.status === 'OUTBOUND' || task.status === 'IN_TRANSIT') {
      groups.transit.push(no);
      if (task.timeliness === 'WITHIN_GRACE') groups.transit_late.push(no);
      if (task.timeliness === 'OVER_GRACE') groups.transit_over.push(no);
      return;
    }
    if (task.timeliness === 'PUNCTUAL') groups.arrived_punctual.push(no);
    if (task.timeliness === 'WITHIN_GRACE') groups.arrived_late.push(no);
    if (task.timeliness === 'OVER_GRACE') groups.arrived_over.push(no);
  });
  ok(res, { ...carrier, task_groups: groups });
}));

/** 校验并归一化承运商入参（新增/编辑共用） */
function normalizeCarrierBody(body) {
  const carrier_name = String(body.carrier_name ?? body.carrierName ?? '').trim();
  const contact_person = String(body.contact_person ?? body.contactPerson ?? '').trim();
  if (!carrier_name) throw errParam('承运商名称必填');
  if (carrier_name.length > 128) throw errParam('承运商名称不能超过 128 字');
  if (!contact_person) throw errParam('联系人必填');
  const contact_phone = assertPhone(body.contact_phone ?? body.contactPhone, { label: '联系电话' });
  const cooperation_routes = (body.cooperation_routes ?? body.cooperationRoutes)?.toString().trim() || null;
  const remark = body.remark?.toString().trim() || null;
  // 第三方承运商ID：外部系统主键，选填，全局唯一（派单/回传可用其定位）
  const external_carrier_id = (body.external_carrier_id ?? body.externalCarrierId)?.toString().trim() || null;
  if (external_carrier_id && external_carrier_id.length > 64) throw errParam('第三方承运商ID不能超过 64 字');
  if (cooperation_routes && cooperation_routes.length > 512) throw errParam('合作路线不能超过 512 字');
  if (remark && remark.length > 512) throw errParam('备注不能超过 512 字');
  return { carrier_name, contact_person, contact_phone, cooperation_routes, remark, external_carrier_id };
}

/** 第三方承运商ID去重（A0002） */
async function assertExternalCarrierIdUnique(externalCarrierId, excludeId) {
  if (!externalCarrierId) return;
  const dup = await query(
    `SELECT id FROM carrier WHERE external_carrier_id = ? AND deleted = 0${excludeId ? ' AND id != ?' : ''}`,
    excludeId ? [externalCarrierId, excludeId] : [externalCarrierId]
  );
  if (dup.length) throw errBiz(`第三方承运商ID ${externalCarrierId} 已被其他承运商使用`);
}

/** 新增：编码系统自动生成，名称去重(A0002) */
router.post('/', wrap(async (req, res) => {
  const access = await requirePerm(req, 'carriers:create');
  const operator = access.accountName || '系统管理员';
  const v = normalizeCarrierBody(req.body);
  const dup = await query('SELECT id FROM carrier WHERE carrier_name = ? AND deleted = 0', [v.carrier_name]);
  if (dup.length) throw errBiz('承运商名称已存在，请勿重复添加');
  await assertExternalCarrierIdUnique(v.external_carrier_id);

  const carrier_code = await nextSeq('CAR');
  const r = await query(
    `INSERT INTO carrier (carrier_code, external_carrier_id, carrier_name, contact_person, contact_phone, cooperation_routes, remark, status, create_name, update_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [carrier_code, v.external_carrier_id, v.carrier_name, v.contact_person, v.contact_phone, v.cooperation_routes, v.remark, operator, operator]
  );
  const [created] = await query('SELECT * FROM carrier WHERE id = ?', [r.insertId]);
  void logRequestOperation(req, {
    bizType: 'CARRIER_CREATE',
    bizName: '新增承运商',
    bizNo: created.carrier_code,
    operator,
    responseBody: created,
  });
  ok(res, created);
}));

/** 编辑：编码只读；名称改名校验去重(A0002) */
router.put('/:id', wrap(async (req, res) => {
  const access = await requirePerm(req, 'carriers:edit');
  const operator = access.accountName || '系统管理员';
  const id = Number(req.params.id);
  const [exist] = await query('SELECT * FROM carrier WHERE id = ? AND deleted = 0', [id]);
  if (!exist) throw errNotFound('承运商不存在');

  const v = normalizeCarrierBody({
    ...req.body,
    carrier_name: req.body.carrier_name ?? req.body.carrierName ?? exist.carrier_name,
    contact_person: req.body.contact_person ?? req.body.contactPerson ?? exist.contact_person,
    contact_phone: req.body.contact_phone ?? req.body.contactPhone ?? exist.contact_phone,
    cooperation_routes: req.body.cooperation_routes ?? req.body.cooperationRoutes ?? exist.cooperation_routes,
    external_carrier_id: req.body.external_carrier_id ?? req.body.externalCarrierId ?? exist.external_carrier_id,
    remark: req.body.remark ?? exist.remark,
  });
  const dup = await query('SELECT id FROM carrier WHERE carrier_name = ? AND deleted = 0 AND id != ?', [v.carrier_name, id]);
  if (dup.length) throw errBiz('承运商名称已存在，请勿重复添加');
  await assertExternalCarrierIdUnique(v.external_carrier_id, id);

  await query(
    `UPDATE carrier SET external_carrier_id = ?, carrier_name = ?, contact_person = ?, contact_phone = ?, cooperation_routes = ?, remark = ?, update_name = ? WHERE id = ?`,
    [v.external_carrier_id, v.carrier_name, v.contact_person, v.contact_phone, v.cooperation_routes, v.remark, operator, id]
  );
  const [updated] = await query('SELECT * FROM carrier WHERE id = ?', [id]);
  void logRequestOperation(req, {
    bizType: 'CARRIER_UPDATE',
    bizName: '编辑承运商',
    bizNo: updated.carrier_code,
    operator,
    responseBody: updated,
  });
  ok(res, updated);
}));

/** 停用/启用：停用后不可被派单，不影响在途运单 */
router.put('/:id/status', wrap(async (req, res) => {
  const access = await requirePerm(req, 'carriers:status');
  const operator = access.accountName || '系统管理员';
  const id = Number(req.params.id);
  const { status } = req.body;
  if (!Number.isInteger(Number(status)) || ![0, 1].includes(Number(status))) {
    throw errParam('状态值仅支持 1（合作中）或 0（已停用）');
  }
  const st = Number(status);
  const [exist] = await query('SELECT * FROM carrier WHERE id = ? AND deleted = 0', [id]);
  if (!exist) throw errNotFound('承运商不存在');

  await query('UPDATE carrier SET status = ?, update_name = ? WHERE id = ?', [st, operator, id]);
  const [updated] = await query('SELECT * FROM carrier WHERE id = ?', [id]);
  void logRequestOperation(req, {
    bizType: 'CARRIER_STATUS',
    bizName: st === 1 ? '启用承运商' : '停用承运商',
    bizNo: exist.carrier_code,
    operator,
    responseBody: { id, status: st },
  });
  ok(res, updated, 'success');
}));

/** 获取承运商计费标准 */
router.get('/:id/freight-rules', wrap(async (req, res) => {
  await requireAuthAccess(req);
  const id = Number(req.params.id);
  const [carrier] = await query('SELECT id, carrier_name FROM carrier WHERE id = ? AND deleted = 0', [id]);
  if (!carrier) throw errNotFound('承运商不存在');

  const rules = await getCarrierFreightRules(id);
  ok(res, {
    carrier_id: carrier.id,
    carrier_name: carrier.carrier_name,
    rules: rules.map((r) => ({
      id: r.id,
      carrier_id: r.carrier_id,
      min_mileage: Number(r.min_mileage),
      max_mileage: r.max_mileage == null ? null : Number(r.max_mileage),
      unit_price: Number(r.unit_price),
      sort_order: Number(r.sort_order),
      rule_label: formatRuleLabel(r),
    })),
  });
}));

/** 保存承运商计费标准（全量覆盖） */
router.put('/:id/freight-rules', requireAuth(['ADMIN']), requireFreightRulePerm(), wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (req.access?.carriers && req.access.carriers !== 'ALL' && !req.access.carriers.includes(id)) {
    throw errBiz('无权配置该承运商的计费标准');
  }
  const [carrier] = await query('SELECT id, carrier_name FROM carrier WHERE id = ? AND deleted = 0', [id]);
  if (!carrier) throw errNotFound('承运商不存在');

  const rules = normalizeFreightRules(req.body?.rules ?? []);
  await withTransaction(async (conn) => {
    await conn.query('UPDATE carrier_freight_rule SET deleted = 1 WHERE carrier_id = ? AND deleted = 0', [id]);
    for (const r of rules) {
      await conn.query(
        `INSERT INTO carrier_freight_rule (carrier_id, min_mileage, max_mileage, unit_price, sort_order, status)
         VALUES (?, ?, ?, ?, ?, 1)`,
        [id, r.min_mileage, r.max_mileage, r.unit_price, r.sort_order]
      );
    }
  });

  const saved = await getCarrierFreightRules(id);
  const responsePayload = {
    carrier_id: carrier.id,
    carrier_name: carrier.carrier_name,
    rules: saved.map(mapFreightRule),
  };
  void logRequestOperation(req, {
    bizType: 'CARRIER_FREIGHT_RULE_SAVE',
    bizName: '承运商计费标准变更',
    bizNo: carrier.carrier_name,
    operator: req.auth?.name || req.auth?.username || '系统管理员',
    responseBody: responsePayload,
  });
  ok(res, responsePayload, '计费标准保存成功');
}));

/** 按承运商计费标准与里程试算计划运费 */
router.post('/:id/calculate-freight', wrap(async (req, res) => {
  await requireAuthAccess(req);
  const id = Number(req.params.id);
  const [carrier] = await query('SELECT id, carrier_name FROM carrier WHERE id = ? AND deleted = 0', [id]);
  if (!carrier) throw errNotFound('承运商不存在');

  let mileage = req.body?.mileage;
  if ((mileage === undefined || mileage === null || mileage === '') && req.body?.task_id) {
    const [task] = await query('SELECT id, mileage, route_mileage FROM shipping_task WHERE id = ? AND deleted = 0', [Number(req.body.task_id)]);
    if (!task) throw errNotFound('发运任务不存在');
    const routeKm = Number(task.route_mileage);
    mileage = Number.isFinite(routeKm) && routeKm > 0 ? routeKm : task.mileage;
  }

  const m = Number(mileage);
  if (!Number.isFinite(m) || m <= 0) {
    throw errParam('请输入大于 0 的里程（km）');
  }

  const rules = Array.isArray(req.body?.rules)
    ? normalizeFreightRules(req.body.rules)
    : await getCarrierFreightRules(id);

  if (!rules.length) {
    ok(res, {
      configured: false,
      carrier_id: carrier.id,
      carrier_name: carrier.carrier_name,
      mileage: Number(m.toFixed(2)),
      plan_freight: null,
      unit_price: null,
      rule_label: null,
    }, '该承运商尚未配置计费标准');
    return;
  }

  const calc = calculateFreightByRules(m, rules);
  if (!calc) {
    throw errBiz(`里程 ${m} km 未匹配到任何计费区间，请检查承运商计费标准`);
  }

  ok(res, {
    configured: true,
    carrier_id: carrier.id,
    carrier_name: carrier.carrier_name,
    ...calc,
  });
}));

module.exports = router;
