/**
 * 账号与角色分开。
 * 角色配置功能权限（模块 + 按钮）和承运商运单数据权限。
 */
const { query } = require('../db');
const { errAuth, errBiz } = require('../helpers');
const { verifyToken } = require('./security');

/** 功能权限目录。kind 决定这组权限属于哪类登录端。 */
const MODULES = [
  {
    code: 'dashboard', name: '工作台', kind: 'PLATFORM',
    actions: [{ code: 'dashboard:view', name: '查看' }],
  },
  {
    code: 'carriers', name: '承运商管理', kind: 'PLATFORM',
    actions: [
      { code: 'carriers:view', name: '查看' },
      { code: 'carriers:create', name: '新增' },
      { code: 'carriers:edit', name: '编辑' },
      { code: 'carriers:status', name: '启用/停用' },
      { code: 'carriers:freight-rules', name: '计费标准配置' },
      { code: 'carriers:export', name: '导出' },
    ],
  },
  {
    code: 'drivers', name: '司机管理', kind: 'PLATFORM',
    actions: [
      { code: 'drivers:view', name: '查看' },
      { code: 'drivers:create', name: '新增' },
      { code: 'drivers:edit', name: '编辑' },
      { code: 'drivers:status', name: '启用/停用' },
      { code: 'drivers:export', name: '导出' },
    ],
  },
  {
    code: 'pickup-points', name: '发运地点管理', kind: 'PLATFORM',
    actions: [
      { code: 'pickup-points:view', name: '查看' },
      { code: 'pickup-points:create', name: '新增' },
      { code: 'pickup-points:edit', name: '编辑' },
      { code: 'pickup-points:delete', name: '删除' },
    ],
  },
  {
    code: 'tasks', name: '发运任务', kind: 'PLATFORM',
    actions: [
      { code: 'tasks:view', name: '查看' },
      { code: 'tasks:dispatch', name: '派单' },
      { code: 'tasks:edit-route', name: '编辑起终点' },
      { code: 'tasks:reassign', name: '改派' },
      { code: 'tasks:cancel', name: '取消派单' },
      { code: 'tasks:create', name: '手工创建' },
      { code: 'tasks:manual-cancel', name: '取消手工任务' },
      { code: 'tasks:manual-edit', name: '编辑手工任务' },
      { code: 'tasks:export', name: '导出' },
    ],
  },
  {
    code: 'exceptions', name: '异常审批', kind: 'PLATFORM',
    actions: [
      { code: 'exceptions:view', name: '查看' },
      { code: 'exceptions:review', name: '审批' },
    ],
  },
  {
    code: 'tracking', name: '运输监控', kind: 'PLATFORM',
    actions: [{ code: 'tracking:view', name: '查看' }],
  },
  {
    code: 'freight', name: '结算管理', kind: 'PLATFORM',
    actions: [
      { code: 'freight:view', name: '查看' },
      { code: 'freight:export', name: '导出' },
      { code: 'freight:adjust', name: '调整运费' },
      { code: 'freight:reconcile', name: '确认对账' },
    ],
  },
  {
    code: 'esigns', name: '电子签台账', kind: 'PLATFORM',
    actions: [
      { code: 'esigns:view', name: '查看' },
      { code: 'esigns:export', name: '导出' },
    ],
  },
  {
    code: 'reports', name: '报表', kind: 'PLATFORM',
    actions: [
      { code: 'reports:view', name: '查看' },
      { code: 'reports:export', name: '导出' },
    ],
  },
  {
    code: 'accounts', name: '账号管理', kind: 'PLATFORM',
    actions: [
      { code: 'accounts:view', name: '查看' },
      { code: 'accounts:create', name: '新增' },
      { code: 'accounts:edit', name: '编辑' },
    ],
  },
  {
    code: 'roles', name: '角色管理', kind: 'PLATFORM',
    actions: [
      { code: 'roles:view', name: '查看' },
      { code: 'roles:create', name: '新增' },
      { code: 'roles:edit', name: '编辑' },
      { code: 'roles:perm', name: '配置权限' },
    ],
  },
  {
    code: 'outboundRecords', name: '系统日志', kind: 'PLATFORM',
    actions: [{ code: 'outboundRecords:view', name: '查看' }],
  },
  {
    code: 'portal-dashboard', name: '承运商工作台', kind: 'CARRIER',
    actions: [{ code: 'portal.dashboard:view', name: '查看' }],
  },
  {
    code: 'portal-tasks', name: '运输任务', kind: 'CARRIER',
    actions: [
      { code: 'portal.tasks:view', name: '查看' },
      { code: 'portal.tasks:accept', name: '接单' },
      { code: 'portal.tasks:assign', name: '分配司机' },
    ],
  },
  {
    code: 'portal-drivers', name: '承运商司机', kind: 'CARRIER',
    actions: [
      { code: 'portal.drivers:view', name: '查看' },
      { code: 'portal.drivers:create', name: '新增' },
      { code: 'portal.drivers:edit', name: '编辑' },
      { code: 'portal.drivers:status', name: '启用/停用' },
    ],
  },
  {
    code: 'portal-messages', name: '消息中心', kind: 'CARRIER',
    actions: [{ code: 'portal.messages:view', name: '查看' }],
  },
  {
    code: 'mini-tasks', name: '我的任务', kind: 'DRIVER',
    actions: [
      { code: 'mini.tasks:view', name: '查看' },
      { code: 'mini.tasks:pickup', name: '确认提车' },
      { code: 'mini.tasks:arrive', name: '确认到达' },
      { code: 'mini.tasks:finish', name: '结单' },
    ],
  },
];

const ALL_CODES = MODULES.flatMap((mod) => mod.actions.map((action) => action.code));
const CODES_BY_KIND = {
  PLATFORM: new Set(MODULES.filter((mod) => mod.kind === 'PLATFORM').flatMap((mod) => mod.actions.map((a) => a.code))),
  CARRIER: new Set(MODULES.filter((mod) => mod.kind === 'CARRIER').flatMap((mod) => mod.actions.map((a) => a.code))),
  DRIVER: new Set(MODULES.filter((mod) => mod.kind === 'DRIVER').flatMap((mod) => mod.actions.map((a) => a.code))),
};

function codesOf(kind) {
  if (kind === 'SUPER') return [...ALL_CODES];
  return [...(CODES_BY_KIND[kind] || [])];
}

function accountTypeOf(role) {
  if (role.role_kind === 'SUPER' || role.role_kind === 'PLATFORM') return 'ADMIN';
  if (role.role_kind === 'DRIVER') return 'DRIVER';
  return role.role_code === 'CARRIER002' ? 'CARRIER_DISPATCHER' : 'CARRIER_ADMIN';
}

async function columnExists(table, column) {
  const rows = await query(`SHOW COLUMNS FROM \`${table}\` LIKE ?`, [column]);
  return rows.length > 0;
}

async function ensureAccess() {
  await query(`CREATE TABLE IF NOT EXISTS sys_role (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    role_code VARCHAR(32) NOT NULL,
    role_name VARCHAR(64) NOT NULL,
    role_kind VARCHAR(16) NOT NULL COMMENT 'PLATFORM/CARRIER/DRIVER',
    remark VARCHAR(255) DEFAULT NULL,
    status TINYINT NOT NULL DEFAULT 1,
    builtin TINYINT NOT NULL DEFAULT 0,
    create_name VARCHAR(64) DEFAULT NULL COMMENT '创建人',
    update_name VARCHAR(64) DEFAULT NULL COMMENT '更新人',
    create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    deleted TINYINT NOT NULL DEFAULT 0,
    PRIMARY KEY (id),
    UNIQUE KEY uk_role_code (role_code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='角色'`);

  if (!(await columnExists('sys_role', 'create_name'))) {
    await query("ALTER TABLE sys_role ADD COLUMN create_name VARCHAR(64) DEFAULT NULL COMMENT '创建人' AFTER builtin");
  }
  if (!(await columnExists('sys_role', 'update_name'))) {
    await query("ALTER TABLE sys_role ADD COLUMN update_name VARCHAR(64) DEFAULT NULL COMMENT '更新人' AFTER create_name");
  }
  await query("UPDATE sys_role SET create_name = '系统初始化' WHERE create_name IS NULL");

  await query(`CREATE TABLE IF NOT EXISTS sys_role_perm (
    role_id BIGINT UNSIGNED NOT NULL,
    perm_code VARCHAR(64) NOT NULL,
    PRIMARY KEY (role_id, perm_code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='角色功能权限'`);

  await query(`CREATE TABLE IF NOT EXISTS sys_role_data (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    role_id BIGINT UNSIGNED NOT NULL,
    data_type VARCHAR(32) NOT NULL COMMENT '维度标识:CARRIER/TASK_TYPE/REGION/FACTORY/SALES_PERSON',
    data_value VARCHAR(128) NOT NULL COMMENT '维度值、* 或 SELF',
    PRIMARY KEY (id),
    UNIQUE KEY uk_role_data (role_id, data_type, data_value)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='角色数据权限'`);
  await query("ALTER TABLE sys_role_data MODIFY COLUMN data_type VARCHAR(32) NOT NULL, MODIFY COLUMN data_value VARCHAR(128) NOT NULL");

  await query(`CREATE TABLE IF NOT EXISTS sys_account_role (
    account_id BIGINT UNSIGNED NOT NULL,
    role_id BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (account_id, role_id),
    KEY idx_role_id (role_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='账号多角色关联'`);

  if (!(await columnExists('sys_account', 'role_id'))) {
    await query('ALTER TABLE sys_account ADD COLUMN role_id BIGINT UNSIGNED DEFAULT NULL COMMENT \'角色ID\' AFTER role');
  }
  if (!(await columnExists('shipping_task', 'material_type'))) {
    await query("ALTER TABLE shipping_task ADD COLUMN material_type VARCHAR(16) DEFAULT NULL COMMENT '物料类型:FINISHED-成品,LOOSE-散件' AFTER ship_method");
  }

  // 内置角色编码统一为「端前缀 + 三位流水」，历史编码先迁移
  const legacyCodes = {
    PLATFORM_ADMIN: 'PLATFORM001',
    CARRIER_ADMIN: 'CARRIER001',
    CARRIER_DISPATCHER: 'CARRIER002',
    DRIVER: 'DRIVER001',
  };
  for (const [oldCode, newCode] of Object.entries(legacyCodes)) {
    const [oldRows, newRows] = await Promise.all([
      query('SELECT id FROM sys_role WHERE role_code = ? LIMIT 1', [oldCode]),
      query('SELECT id FROM sys_role WHERE role_code = ? LIMIT 1', [newCode]),
    ]);
    if (oldRows.length && !newRows.length) {
      await query('UPDATE sys_role SET role_code = ? WHERE id = ?', [newCode, oldRows[0].id]);
      await query('UPDATE sys_account SET role = ? WHERE role = ?', [newCode, oldCode]);
    }
  }

  const builtins = [
    { code: 'PLATFORM001', name: '超级管理员', kind: 'SUPER', remark: '超级管理员，全部功能与全部数据' },
    { code: 'CARRIER001', name: '承运商管理员', kind: 'CARRIER', remark: '承运商后台；运单范围取账号所属承运商' },
    { code: 'CARRIER002', name: '承运商调度', kind: 'CARRIER', remark: '承运商后台，不含司机新增与停用' },
    { code: 'DRIVER001', name: '司机', kind: 'DRIVER', remark: '只能登录小程序' },
  ];
  for (const role of builtins) {
    const rows = await query('SELECT id FROM sys_role WHERE role_code = ? AND deleted = 0', [role.code]);
    let id = rows[0]?.id;
    if (!id) {
      const ins = await query(
        `INSERT INTO sys_role (role_code, role_name, role_kind, remark, status, builtin, create_name, update_name)
         VALUES (?, ?, ?, ?, 1, 1, '系统初始化', '系统初始化')`,
        [role.code, role.name, role.kind, role.remark]
      );
      id = ins.insertId;
    } else if (role.code === 'PLATFORM001') {
      await query('UPDATE sys_role SET role_kind = \'SUPER\' WHERE id = ? AND role_kind <> \'SUPER\'', [id]);
      await query("UPDATE sys_role SET remark = REPLACE(remark, '超级管理元', '超级管理员') WHERE id = ? AND remark LIKE '%超级管理元%'", [id]);
    }
    const permCount = await query('SELECT COUNT(*) AS n FROM sys_role_perm WHERE role_id = ?', [id]);
    if (!Number(permCount[0].n)) {
      let perms = codesOf(role.kind);
      if (role.code === 'CARRIER002') {
        perms = perms.filter((code) => code !== 'portal.drivers:create' && code !== 'portal.drivers:status');
      }
      for (const code of perms) {
        await query('INSERT INTO sys_role_perm (role_id, perm_code) VALUES (?, ?)', [id, code]);
      }
    }
    if (role.kind === 'SUPER') {
      for (const code of codesOf(role.kind)) {
        await query('INSERT IGNORE INTO sys_role_perm (role_id, perm_code) VALUES (?, ?)', [id, code]);
      }
    }
    const dataCount = await query("SELECT COUNT(*) AS n FROM sys_role_data WHERE role_id = ? AND data_type = 'CARRIER'", [id]);
    if (!Number(dataCount[0].n)) {
      await query('INSERT INTO sys_role_data (role_id, data_type, data_value) VALUES (?, \'CARRIER\', \'*\')', [id]);
    }
    const taskTypeCount = await query("SELECT COUNT(*) AS n FROM sys_role_data WHERE role_id = ? AND data_type = 'TASK_TYPE'", [id]);
    if (!Number(taskTypeCount[0].n)) {
      await query('INSERT INTO sys_role_data (role_id, data_type, data_value) VALUES (?, \'TASK_TYPE\', \'*\')', [id]);
    }
  }

  await query("UPDATE sys_role_perm SET perm_code = 'portal.outboundRecords:view' WHERE perm_code = 'portal.operationLogs:view'");

  const platformRoles = await query(
    "SELECT id FROM sys_role WHERE deleted = 0 AND role_kind IN ('SUPER', 'PLATFORM')",
  );
  for (const role of platformRoles) {
    for (const code of ['tasks:create', 'tasks:manual-cancel', 'tasks:manual-edit']) {
      await query('INSERT IGNORE INTO sys_role_perm (role_id, perm_code) VALUES (?, ?)', [role.id, code]);
    }
  }
  await query(
    `INSERT IGNORE INTO sys_role_perm (role_id, perm_code)
     SELECT role_id, 'freight:reconcile' FROM sys_role_perm WHERE perm_code = 'freight:adjust'`
  );

  const typeToCode = {
    ADMIN: 'PLATFORM001',
    CARRIER_ADMIN: 'CARRIER001',
    CARRIER_DISPATCHER: 'CARRIER002',
    DRIVER: 'DRIVER001',
  };
  const roles = await query('SELECT id, role_code FROM sys_role WHERE deleted = 0');
  const roleId = Object.fromEntries(roles.map((row) => [row.role_code, row.id]));
  const accounts = await query('SELECT id, account_type, role_id FROM sys_account WHERE deleted = 0 AND role_id IS NULL');
  for (const account of accounts) {
    const code = typeToCode[account.account_type];
    if (code && roleId[code]) {
      await query('UPDATE sys_account SET role_id = ?, role = ? WHERE id = ?', [roleId[code], code, account.id]);
    }
  }
  await query(
    `INSERT IGNORE INTO sys_account_role (account_id, role_id)
     SELECT id, role_id FROM sys_account WHERE deleted = 0 AND role_id IS NOT NULL`
  );
}

const {
  normalizeTaskScope,
  parseRoleDataRows,
  mergeDataRules,
  legacyFromRules,
  defaultRules,
  noneRules,
} = require('./dataDimensions');

async function loadAccess(accountId) {
  const rows = await query(
    `SELECT a.id, a.display_name, a.account_type, a.carrier_id, a.role_id, a.status AS account_status
     FROM sys_account a
     WHERE a.id = ? AND a.deleted = 0`,
    [accountId]
  );
  const account = rows[0];
  if (!account || Number(account.account_status) !== 1) {
    return {
      roleId: account?.role_id ?? null,
      roleIds: [],
      roleCode: null,
      roleName: null,
      roleNames: [],
      roleKind: null,
      accountName: account?.display_name ?? '',
      permissions: [],
      carriers: [],
      allowUnassigned: false,
      taskScope: 'NONE',
      dataRules: noneRules(),
    };
  }

  let roleRows = await query(
    `SELECT r.id, r.role_code, r.role_name, r.role_kind, r.status AS role_status
     FROM sys_account_role ar
     JOIN sys_role r ON r.id = ar.role_id AND r.deleted = 0 AND r.status = 1
     WHERE ar.account_id = ?
     ORDER BY r.builtin DESC, r.id ASC`,
    [accountId]
  );
  if (!roleRows.length && account.role_id) {
    roleRows = await query(
      `SELECT id, role_code, role_name, role_kind, status AS role_status
       FROM sys_role
       WHERE id = ? AND deleted = 0 AND status = 1`,
      [account.role_id]
    );
  }
  if (!roleRows.length) {
    return {
      roleId: account.role_id ?? null,
      roleIds: [],
      roleCode: null,
      roleName: null,
      roleNames: [],
      roleKind: null,
      accountName: account.display_name ?? '',
      permissions: [],
      carriers: [],
      allowUnassigned: false,
      taskScope: 'NONE',
      dataRules: noneRules(),
    };
  }

  const roleIds = roleRows.map((r) => Number(r.id));
  const superRole = roleRows.find((r) => r.role_kind === 'SUPER');
  const primaryRole = superRole || roleRows[0];
  const placeholders = roleIds.map(() => '?').join(',');

  const perms = await query(`SELECT DISTINCT perm_code FROM sys_role_perm WHERE role_id IN (${placeholders})`, roleIds);
  const dataRows = await query(`SELECT role_id, data_type, data_value FROM sys_role_data WHERE role_id IN (${placeholders})`, roleIds);

  const perRoleRules = roleRows.map((role) => {
    if (role.role_kind === 'SUPER') return defaultRules();
    const matched = dataRows.filter((d) => Number(d.role_id) === Number(role.id));
    return parseRoleDataRows(matched);
  });
  const dataRules = mergeDataRules(perRoleRules);
  const legacy = legacyFromRules(dataRules);
  let carriers = legacy.carriers;

  const hasPlatformOrSuper = roleRows.some((r) => r.role_kind === 'SUPER' || r.role_kind === 'PLATFORM');
  if (!hasPlatformOrSuper && primaryRole.role_kind === 'CARRIER') {
    const own = Number(account.carrier_id);
    if (!own) carriers = [];
    else if (carriers === 'ALL') carriers = [own];
    else carriers = carriers.filter((id) => id === own);
    dataRules.carrier_id = carriers.length ? { operator: 'IN', values: carriers } : { operator: 'NONE', values: [] };
  }
  if (!hasPlatformOrSuper && primaryRole.role_kind === 'DRIVER') {
    carriers = [];
    dataRules.carrier_id = { operator: 'NONE', values: [] };
  }

  const permissions = superRole ? codesOf('SUPER') : perms.map((row) => row.perm_code);
  const carrierRule = dataRules.carrier_id;
  const allowUnassigned = Boolean(
    hasPlatformOrSuper && (
      superRole
      || carrierRule?.operator === 'ALL'
      || (carrierRule?.operator === 'IN' && Array.isArray(carrierRule.values) && carrierRule.values.includes('UNASSIGNED'))
    ),
  );

  return {
    roleId: Number(primaryRole.id),
    roleIds,
    roleCode: primaryRole.role_code,
    roleName: roleRows.map((r) => r.role_name).join('、'),
    roleNames: roleRows.map((r) => r.role_name),
    roleKind: primaryRole.role_kind,
    accountName: account.display_name || '',
    permissions,
    carriers,
    allowUnassigned,
    taskScope: legacy.taskScope,
    dataRules,
  };
}

/** 把角色的承运商范围追加到运单查询。未登录不限制（外部接口）。 */
function applyTaskScope(where, params, access) {
  if (!access) return;
  if (access.carriers !== 'ALL') {
    if (!access.carriers.length) {
      where.push(access.allowUnassigned ? 't.carrier_id IS NULL' : '1 = 0');
    } else {
      const inSql = `t.carrier_id IN (${access.carriers.map(() => '?').join(',')})`;
      where.push(access.allowUnassigned ? `(${inSql} OR t.carrier_id IS NULL)` : inSql);
      params.push(...access.carriers);
    }
  }
}

/** 从 req.auth 或 Authorization Bearer 解析当前登录账号权限上下文 */
async function accessOf(req) {
  if (req.auth?.sub) return loadAccess(req.auth.sub);
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const payload = verifyToken(token);
  if (!payload?.sub) return null;
  return loadAccess(payload.sub);
}

/** 要求已登录账号且账号/角色处于启用状态 */
async function requireAuthAccess(req) {
  const access = await accessOf(req);
  if (!access || !access.roleKind) throw errAuth('登录已失效或账号已停用，请重新登录');
  return access;
}

/** 要求具备指定功能权限码（SUPER 默认全量） */
async function requirePerm(req, code) {
  const access = await requireAuthAccess(req);
  if (access.roleKind !== 'SUPER' && !(access.permissions || []).includes(code)) {
    throw errBiz('当前角色没有该操作权限');
  }
  return access;
}

module.exports = {
  MODULES,
  ALL_CODES,
  codesOf,
  accountTypeOf,
  ensureAccess,
  loadAccess,
  applyTaskScope,
  normalizeTaskScope,
  requireAuthAccess,
  requirePerm,
};
