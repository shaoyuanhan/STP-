/**
 * 角色管理（仅平台管理员，且需角色权限）
 * 前缀 /api/portal/roles
 */
const { Router } = require('express');
const { query } = require('../db');
const { wrap, ok, pageOf, pageData, errParam, errBiz, errNotFound } = require('../helpers');
const { requireAuth } = require('../services/security');
const { MODULES, ALL_CODES, accountTypeOf, loadAccess } = require('../services/access');
const { logRequestOperation } = require('../services/operationLogger');
const {
  loadDimensionCatalog,
  parseRoleDataRows,
  legacyFromRules,
  normalizeSaveRules,
  rulesToRows,
} = require('../services/dataDimensions');

const router = Router();
router.use(requireAuth(['ADMIN']));

async function assertPerm(req, code) {
  const access = await loadAccess(req.auth.sub);
  if (!access.permissions.includes(code)) throw errBiz('当前角色没有该操作权限');
  return access;
}

router.get('/catalog', wrap(async (req, res) => {
  await assertPerm(req, 'roles:view');
  const { carriers, dimensions } = await loadDimensionCatalog();
  const modules = MODULES;
  ok(res, { modules, carriers, dimensions });
}));

router.get('/', wrap(async (req, res) => {
  await assertPerm(req, 'roles:view');
  const { page, size, offset } = pageOf(req.query);
  const where = ['deleted = 0'];
  const params = [];
  const like = (col, value) => {
    const v = String(value ?? '').trim();
    if (!v) return;
    where.push(`${col} LIKE ?`);
    params.push(`%${v}%`);
  };
  like('role_name', req.query.role_name);
  like('role_code', req.query.role_code);
  if (req.query.status !== '' && req.query.status !== undefined && req.query.status !== null) {
    where.push('status = ?');
    params.push(Number(req.query.status));
  }
  const keyword = String(req.query.keyword ?? '').trim();
  if (keyword) {
    where.push('(role_name LIKE ? OR role_code LIKE ?)');
    params.push(`%${keyword}%`, `%${keyword}%`);
  }
  const whereSql = where.join(' AND ');
  const totalRows = await query(`SELECT COUNT(*) AS n FROM sys_role WHERE ${whereSql}`, params);
  const list = await query(
    `SELECT id, role_code, role_name, role_kind, remark, status, builtin,
            create_time, create_name, update_time, update_name
     FROM sys_role WHERE ${whereSql} ORDER BY builtin DESC, id ASC LIMIT ? OFFSET ?`,
    [...params, size, offset]
  );
  ok(res, pageData(list, Number(totalRows[0].n), page, size));
}));

router.get('/:id', wrap(async (req, res) => {
  await assertPerm(req, 'roles:view');
  const id = Number(req.params.id);
  const rows = await query('SELECT * FROM sys_role WHERE id = ? AND deleted = 0', [id]);
  if (!rows.length) throw errNotFound('角色不存在');
  const perms = await query('SELECT perm_code FROM sys_role_perm WHERE role_id = ?', [id]);
  const data = await query('SELECT data_type, data_value FROM sys_role_data WHERE role_id = ?', [id]);
  const dataRules = parseRoleDataRows(data);
  const legacy = legacyFromRules(dataRules);
  ok(res, {
    ...rows[0],
    permissions: perms.map((row) => row.perm_code),
    carrier_ids: legacy.carriers === 'ALL' ? [] : legacy.carriers,
    carrier_all: legacy.carriers === 'ALL',
    task_scope: legacy.taskScope,
    data_rules: dataRules,
  });
}));

/** 角色编码统一按 PLATFORM + 三位流水生成 */
async function nextRoleCode() {
  const prefix = 'PLATFORM';
  const rows = await query('SELECT role_code FROM sys_role WHERE role_code LIKE ?', [`${prefix}%`]);
  let max = 0;
  for (const row of rows) {
    const matched = /^([A-Z]+)(\d{3})$/.exec(String(row.role_code));
    if (matched && matched[1] === prefix) max = Math.max(max, Number(matched[2]));
  }
  return `${prefix}${String(max + 1).padStart(3, '0')}`;
}

function readRoleBody(body, current) {
  const roleName = String(body.role_name ?? current?.role_name ?? '').trim();
  if (!roleName) throw errParam('请填写角色名称');
  const remark = String(body.remark ?? current?.remark ?? '').trim() || null;
  const status = body.status === undefined ? Number(current?.status ?? 1) : (Number(body.status) === 1 ? 1 : 0);
  return { roleName, remark, status };
}

async function assertRoleNameAvailable(roleName, excludeId = 0) {
  const rows = await query(
    'SELECT id FROM sys_role WHERE role_name = ? AND deleted = 0 AND id <> ? LIMIT 1',
    [roleName, excludeId]
  );
  if (rows.length) throw errBiz('角色名称已存在，请更换');
}

router.post('/', wrap(async (req, res) => {
  await assertPerm(req, 'roles:create');
  const role = readRoleBody(req.body);
  await assertRoleNameAvailable(role.roleName);
  const roleCode = await nextRoleCode();
  const operator = req.auth.name || '平台管理员';
  const ins = await query(
    `INSERT INTO sys_role (role_code, role_name, role_kind, remark, status, builtin, create_name, update_name)
     VALUES (?, ?, 'PLATFORM', ?, ?, 0, ?, ?)`,
    [roleCode, role.roleName, role.remark, role.status, operator, operator]
  );
  void logRequestOperation(req, {
    bizType: 'ROLE_CREATE',
    bizName: '新增角色',
    bizNo: roleCode,
    operator,
    responseBody: { id: ins.insertId, role_code: roleCode, role_name: role.roleName },
  });
  ok(res, { id: ins.insertId, role_code: roleCode }, '角色已创建');
}));

router.put('/:id', wrap(async (req, res) => {
  await assertPerm(req, 'roles:edit');
  const id = Number(req.params.id);
  const rows = await query('SELECT * FROM sys_role WHERE id = ? AND deleted = 0', [id]);
  if (!rows.length) throw errNotFound('角色不存在');
  const current = rows[0];
  const role = readRoleBody(req.body, current);
  if (role.roleName !== current.role_name) await assertRoleNameAvailable(role.roleName, id);
  if (Number(current.builtin) === 1 && current.role_kind === 'SUPER' && role.status === 0) {
    throw errBiz('内置超级管理员角色不能停用');
  }
  const operator = req.auth.name || '平台管理员';
  await query(
    'UPDATE sys_role SET role_name = ?, remark = ?, status = ?, update_name = ? WHERE id = ?',
    [role.roleName, role.remark, role.status, operator, id]
  );
  const accountType = accountTypeOf(current);
  await query('UPDATE sys_account SET account_type = ? WHERE role_id = ? AND deleted = 0', [accountType, id]);
  void logRequestOperation(req, {
    bizType: 'ROLE_UPDATE',
    bizName: '编辑角色',
    bizNo: current.role_code,
    operator,
    responseBody: { id, role_name: role.roleName, status: role.status },
  });
  ok(res, { id }, '角色已更新');
}));

router.put('/:id/permissions', wrap(async (req, res) => {
  await assertPerm(req, 'roles:perm');
  const id = Number(req.params.id);
  const rows = await query('SELECT id FROM sys_role WHERE id = ? AND deleted = 0', [id]);
  if (!rows.length) throw errNotFound('角色不存在');
  const permissions = [...new Set((req.body.permissions || []).map((code) => String(code)))].filter((code) => ALL_CODES.includes(code));

  await query('DELETE FROM sys_role_perm WHERE role_id = ?', [id]);
  for (const code of permissions) {
    await query('INSERT INTO sys_role_perm (role_id, perm_code) VALUES (?, ?)', [id, code]);
  }
  void logRequestOperation(req, {
    bizType: 'ROLE_PERMISSIONS',
    bizName: '配置角色功能权限',
    bizNo: String(id),
    operator: req.auth.name || '平台管理员',
    responseBody: { id, count: permissions.length },
  });
  ok(res, { id }, '功能权限已保存');
}));

router.put('/:id/data-scope', wrap(async (req, res) => {
  await assertPerm(req, 'roles:perm');
  const id = Number(req.params.id);
  const rows = await query('SELECT * FROM sys_role WHERE id = ? AND deleted = 0', [id]);
  if (!rows.length) throw errNotFound('角色不存在');
  const role = rows[0];
  const scopeAll = role.role_kind === 'SUPER' || role.role_kind === 'PLATFORM';
  const rules = normalizeSaveRules(req.body);
  if (!scopeAll) {
    rules.carrier_id = { operator: 'ALL', values: [] };
    rules.unassigned_task = { operator: 'NONE', values: [] };
  }
  const dbRows = rulesToRows(rules);
  await query('DELETE FROM sys_role_data WHERE role_id = ?', [id]);
  for (const [dataType, dataValue] of dbRows) {
    await query('INSERT INTO sys_role_data (role_id, data_type, data_value) VALUES (?, ?, ?)', [id, dataType, dataValue]);
  }
  const legacy = legacyFromRules(rules);
  void logRequestOperation(req, {
    bizType: 'ROLE_DATA_SCOPE',
    bizName: '配置角色数据权限',
    bizNo: role.role_code,
    operator: req.auth.name || '平台管理员',
    responseBody: { id, task_scope: legacy.taskScope },
  });
  ok(res, { id, task_scope: legacy.taskScope, data_rules: rules }, '数据权限已保存');
}));

module.exports = router;
