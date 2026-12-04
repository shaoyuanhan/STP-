/**
 * 账号管理（仅平台管理员）
 * 前缀 /api/portal/accounts
 * 账号只负责登录身份，功能权限和数据权限在角色上配置。
 */
const { Router } = require('express');
const { query, withTransaction } = require('../db');
const { wrap, ok, pageOf, pageData, errParam, errBiz, errNotFound } = require('../helpers');
const { requireAuth, hashPassword, normalizePhone } = require('../services/security');
const { accountTypeOf, loadAccess } = require('../services/access');
const { logRequestOperation } = require('../services/operationLogger');

const router = Router();
router.use(requireAuth(['ADMIN']));

async function assertAccountPerm(req, code) {
  const access = await loadAccess(req.auth.sub);
  if (!access.permissions.includes(code)) throw errBiz('当前角色没有该操作权限');
}

async function loadRoles(roleIdsInput, fallbackRoleId) {
  const rawList = Array.isArray(roleIdsInput) && roleIdsInput.length
    ? roleIdsInput
    : (fallbackRoleId ? [fallbackRoleId] : []);
  const ids = [...new Set(rawList.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0))];
  if (!ids.length) throw errParam('请至少选择一个角色');
  const rows = await query(
    `SELECT * FROM sys_role WHERE id IN (${ids.map(() => '?').join(',')}) AND deleted = 0 ORDER BY builtin DESC, id ASC`,
    ids
  );
  if (rows.length !== ids.length) throw errNotFound('存在无效或已删除的角色');
  if (rows.some((r) => Number(r.status) !== 1)) throw errBiz('所选角色中包含已停用角色');
  const kinds = new Set(rows.map((r) => r.role_kind));
  if (kinds.has('DRIVER') && rows.length > 1) {
    throw errBiz('司机角色不能与其他角色混选');
  }
  const hasCarrier = kinds.has('CARRIER');
  const hasPlatform = kinds.has('SUPER') || kinds.has('PLATFORM');
  if (hasCarrier && hasPlatform) {
    throw errBiz('承运商角色与平台管理角色不能混选');
  }
  const primary = rows.find((r) => r.role_kind === 'SUPER') || rows[0];
  return { roles: rows, primary, roleIds: rows.map((r) => Number(r.id)) };
}

async function assertRefs(role, carrierId, driverId) {
  if (role.role_kind === 'CARRIER') {
    if (!carrierId) throw errParam('承运商账号必须选择所属承运商');
    const rows = await query('SELECT id FROM carrier WHERE id = ? AND deleted = 0', [carrierId]);
    if (!rows.length) throw errNotFound('承运商不存在');
    return { carrierId: rows[0].id, driverId: null };
  }
  if (role.role_kind === 'DRIVER') {
    if (!driverId) throw errParam('司机账号必须选择对应司机');
    const rows = await query('SELECT id, status FROM driver WHERE id = ? AND deleted = 0', [driverId]);
    if (!rows.length) throw errNotFound('司机不存在');
    if (Number(rows[0].status) !== 1) throw errBiz('该司机已停用，不能开通登录');
    return { carrierId: null, driverId: rows[0].id };
  }
  return { carrierId: null, driverId: null };
}

router.get('/', wrap(async (req, res) => {
  await assertAccountPerm(req, 'accounts:view');
  const { page, size, offset } = pageOf(req.query);
  const where = ['a.deleted = 0'];
  const params = [];
  const like = (col, value) => {
    const v = String(value ?? '').trim();
    if (!v) return;
    where.push(`${col} LIKE ?`);
    params.push(`%${v}%`);
  };
  like('a.username', req.query.username);
  like('a.display_name', req.query.display_name);
  like('a.phone', req.query.phone);
  const keyword = String(req.query.keyword ?? '').trim();
  if (keyword) {
    where.push('(a.username LIKE ? OR a.phone LIKE ? OR a.display_name LIKE ?)');
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }
  const whereSql = where.join(' AND ');
  const totalRows = await query(`SELECT COUNT(*) AS n FROM sys_account a WHERE ${whereSql}`, params);
  const list = await query(
    `SELECT a.id, a.username, a.account_type, a.phone, a.display_name, a.carrier_id, a.driver_id,
            a.role_id, a.role, a.status, a.last_login_time,
            r.role_name, r.role_kind, c.carrier_name, d.driver_name
     FROM sys_account a
     LEFT JOIN sys_role r ON r.id = a.role_id
     LEFT JOIN carrier c ON c.id = a.carrier_id
     LEFT JOIN driver d ON d.id = a.driver_id
     WHERE ${whereSql}
     ORDER BY a.id DESC
     LIMIT ? OFFSET ?`,
    [...params, size, offset]
  );
  if (list.length) {
    const accIds = list.map((a) => a.id);
    const rels = await query(
      `SELECT ar.account_id, r.id AS role_id, r.role_name, r.role_kind
       FROM sys_account_role ar
       JOIN sys_role r ON r.id = ar.role_id AND r.deleted = 0
       WHERE ar.account_id IN (${accIds.map(() => '?').join(',')})
       ORDER BY r.builtin DESC, r.id ASC`,
      accIds
    );
    const byAcc = new Map();
    for (const rel of rels) {
      if (!byAcc.has(rel.account_id)) byAcc.set(rel.account_id, []);
      byAcc.get(rel.account_id).push(rel);
    }
    for (const item of list) {
      const bound = byAcc.get(item.id) || [];
      if (bound.length) {
        item.role_ids = bound.map((b) => Number(b.role_id));
        item.role_names = bound.map((b) => b.role_name);
        item.role_name = item.role_names.join('、');
      } else {
        item.role_ids = item.role_id ? [Number(item.role_id)] : [];
        item.role_names = item.role_name ? [item.role_name] : [];
      }
    }
  }
  ok(res, pageData(list, Number(totalRows[0].n), page, size));
}));

router.post('/', wrap(async (req, res) => {
  await assertAccountPerm(req, 'accounts:create');
  const { primary: role, roleIds } = await loadRoles(req.body.role_ids, req.body.role_id);
  // 司机账号由司机档案自动生成，避免与司机管理两条口径
  if (role.role_kind === 'DRIVER') {
    throw errBiz('司机账号由系统按司机档案自动生成，请在司机管理中启用/停用');
  }
  const accountType = accountTypeOf(role);
  const displayName = String(req.body.display_name ?? '').trim();
  if (!displayName) throw errParam('请填写姓名');
  const phone = normalizePhone(req.body.phone);
  const password = String(req.body.password ?? '');
  if (password.length < 6) throw errParam('密码至少 6 位');
  const refs = await assertRefs(role, req.body.carrier_id, req.body.driver_id);

  const phoneDup = await query(
    'SELECT id FROM sys_account WHERE account_type = ? AND phone = ? AND deleted = 0',
    [accountType, phone]
  );
  if (phoneDup.length) throw errBiz('该类型下手机号已存在');
  if (role.role_kind === 'DRIVER') {
    const bound = await query(
      'SELECT id FROM sys_account WHERE account_type = ? AND driver_id = ? AND deleted = 0',
      ['DRIVER', refs.driverId]
    );
    if (bound.length) throw errBiz('该司机已有登录账号');
  }

  const created = await withTransaction(async (conn) => {
    const [result] = await conn.query(
      `INSERT INTO sys_account
        (account_type, phone, password_hash, display_name, carrier_id, driver_id, role, role_id, status, create_name, update_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        accountType, phone, hashPassword(password), displayName,
        refs.carrierId, refs.driverId, role.role_code, role.id,
        req.auth.name || '平台管理员', req.auth.name || '平台管理员',
      ]
    );
    const id = result.insertId;
    const username = `U-${String(id).padStart(8, '0')}`;
    await conn.query('UPDATE sys_account SET username = ? WHERE id = ?', [username, id]);
    for (const rid of roleIds) {
      await conn.query('INSERT IGNORE INTO sys_account_role (account_id, role_id) VALUES (?, ?)', [id, rid]);
    }
    return { id, username };
  });
  void logRequestOperation(req, {
    bizType: 'ACCOUNT_CREATE',
    bizName: '新增账号',
    bizNo: created.username,
    operator: req.auth.name || '平台管理员',
    requestBody: { ...req.body, password: '***' },
    responseBody: created,
  });
  ok(res, created, '账号已创建');
}));

router.put('/:id', wrap(async (req, res) => {
  await assertAccountPerm(req, 'accounts:edit');
  const id = Number(req.params.id);
  const rows = await query('SELECT * FROM sys_account WHERE id = ? AND deleted = 0', [id]);
  if (!rows.length) throw errNotFound('账号不存在');
  const current = rows[0];
  const { primary: role, roleIds } = await loadRoles(req.body.role_ids, req.body.role_id ?? current.role_id);
  if (role.role_kind === 'DRIVER') {
    throw errBiz('司机账号由系统按司机档案自动生成，请在司机管理中启用/停用');
  }
  const accountType = accountTypeOf(role);
  const displayName = String(req.body.display_name ?? current.display_name).trim();
  if (!displayName) throw errParam('请填写姓名');
  const phone = normalizePhone(req.body.phone ?? current.phone);
  const username = current.username;
  const status = req.body.status === undefined ? Number(current.status) : (Number(req.body.status) === 1 ? 1 : 0);
  const refs = await assertRefs(role, req.body.carrier_id ?? current.carrier_id, req.body.driver_id ?? current.driver_id);

  if (Number(req.auth.sub) === id && (!['SUPER', 'PLATFORM'].includes(role.role_kind) || status !== 1)) {
    throw errBiz('不能取消自己的管理员权限');
  }
  const phoneDup = await query(
    'SELECT id FROM sys_account WHERE account_type = ? AND phone = ? AND deleted = 0 AND id <> ?',
    [accountType, phone, id]
  );
  if (phoneDup.length) throw errBiz('该类型下手机号已存在');
  if (role.role_kind === 'DRIVER') {
    const bound = await query(
      'SELECT id FROM sys_account WHERE account_type = ? AND driver_id = ? AND deleted = 0 AND id <> ?',
      ['DRIVER', refs.driverId, id]
    );
    if (bound.length) throw errBiz('该司机已有登录账号');
  }

  const password = String(req.body.password ?? '');
  if (password && password.length < 6) throw errParam('密码至少 6 位');
  const values = [
    accountType, username, phone, displayName, refs.carrierId, refs.driverId, role.role_code, role.id, status,
    req.auth.name || '平台管理员',
  ];
  let passwordSql = '';
  if (password) {
    passwordSql = ', password_hash = ?';
    values.push(hashPassword(password));
  }
  values.push(id);
  await withTransaction(async (conn) => {
    await conn.query(
      `UPDATE sys_account
       SET account_type = ?, username = ?, phone = ?, display_name = ?, carrier_id = ?, driver_id = ?,
           role = ?, role_id = ?, status = ?, update_name = ?${passwordSql}
       WHERE id = ?`,
      values
    );
    await conn.query('DELETE FROM sys_account_role WHERE account_id = ?', [id]);
    for (const rid of roleIds) {
      await conn.query('INSERT IGNORE INTO sys_account_role (account_id, role_id) VALUES (?, ?)', [id, rid]);
    }
  });
  void logRequestOperation(req, {
    bizType: 'ACCOUNT_UPDATE',
    bizName: '编辑账号',
    bizNo: username,
    operator: req.auth.name || '平台管理员',
    requestBody: { ...req.body, password: password ? '***' : undefined },
    responseBody: { id, username, status, role_id: role.id, role_ids: roleIds },
  });
  ok(res, { id }, '账号已更新');
}));

module.exports = router;
