/**
 * 数据权限维度注册表与统一策略编译器（轻量 ABAC）
 *
 * 扩展新维度只需在 DATA_DIMENSIONS 中声明配置：
 *   - 角色管理「数据权限」弹窗会自动渲染对应维度与可选项
 *   - 后端所有列表/导出/统计/越权校验通过 compileDataScope / assertTaskInDataScope 自动生效
 */
const { query } = require('../db');
const { errBiz } = require('../helpers');

const DATA_DIMENSIONS = [
  {
    key: 'task_type',
    dataType: 'TASK_TYPE',
    label: '业务类型',
    desc: '按运输业务类型隔离可见任务、监控、运费与统计',
    column: 'task_type',
    type: 'ENUM',
    operators: ['ALL', 'IN'],
    allLabel: '全部业务',
    allDesc: '可查看并操作整车交付与试用车全部数据',
    inLabel: '指定业务类型',
    inDesc: '仅限查看下方勾选的业务类型数据',
    options: [
      { value: 'DELIVERY', label: '整车交付' },
      { value: 'TRIAL', label: '试用车' },
    ],
  },
  {
    key: 'carrier_id',
    dataType: 'CARRIER',
    label: '承运商运单',
    desc: '控制该角色可查看与调度的承运商运单范围',
    column: 'carrier_id',
    type: 'ENTITY',
    operators: ['ALL', 'IN'],
    allLabel: '全部承运商',
    allDesc: '不限制承运商，可查看全部承运商下的运单',
    inLabel: '指定承运商',
    inDesc: '仅限查看下方所选承运商关联的运单数据',
    optionsSource: 'carriers',
  },
  {
    key: 'region',
    dataType: 'REGION',
    label: '业务大区',
    desc: '按发运任务所属大区隔离可见数据',
    column: 'region',
    type: 'STRING',
    operators: ['ALL', 'IN'],
    allLabel: '全部大区',
    allDesc: '不限制大区，可查看全部大区运单',
    inLabel: '指定大区',
    inDesc: '仅限查看下方所选大区的运单数据',
    optionsSource: 'distinct_region',
  },
  {
    key: 'factory',
    dataType: 'FACTORY',
    label: '生产工厂',
    desc: '按生产工厂隔离可见发运任务与运单',
    column: 'factory',
    type: 'STRING',
    operators: ['ALL', 'IN'],
    allLabel: '全部工厂',
    allDesc: '不限制工厂，可查看全部工厂运单',
    inLabel: '指定工厂',
    inDesc: '仅限查看下方所选工厂的运单数据',
    optionsSource: 'distinct_factory',
  },
  {
    key: 'sales_person',
    dataType: 'SALES_PERSON',
    label: '销售归属',
    desc: '控制是否仅查看当前登录人名下的发运任务',
    column: 'sales_person',
    type: 'SELF',
    operators: ['ALL', 'SELF'],
    allLabel: '不限销售',
    allDesc: '可查看所有销售人员提交的任务',
    selfLabel: '仅本人提交',
    selfDesc: '仅查看销售人员姓名与当前登录人一致的任务',
  },
];

const DIMENSION_BY_KEY = new Map(DATA_DIMENSIONS.map((d) => [d.key, d]));

function normalizeTaskScope(value) {
  const raw = String(value ?? '').trim().toUpperCase();
  if (raw === 'TRIAL') return 'TRIAL_ONLY';
  if (raw === 'DELIVERY') return 'DELIVERY_ONLY';
  if (raw === 'TRIAL_ONLY' || raw === 'DELIVERY_ONLY') return raw;
  return 'ALL';
}

function defaultRules() {
  const rules = {};
  for (const dim of DATA_DIMENSIONS) {
    rules[dim.key] = { operator: 'ALL', values: [] };
  }
  return rules;
}

/** 从 sys_role_data 行解析为标准 data_rules 结构 */
function parseRoleDataRows(rows = []) {
  const rules = defaultRules();
  for (const dim of DATA_DIMENSIONS) {
    const matched = rows.filter((r) => r.data_type === dim.dataType).map((r) => String(r.data_value));
    if (!matched.length || matched.includes('*') || matched.includes('ALL')) {
      rules[dim.key] = { operator: 'ALL', values: [] };
      continue;
    }
    if (dim.key === 'task_type') {
      const vals = new Set();
      for (const v of matched) {
        if (v === 'TRIAL_ONLY' || v === 'TRIAL') vals.add('TRIAL');
        else if (v === 'DELIVERY_ONLY' || v === 'DELIVERY') vals.add('DELIVERY');
      }
      rules.task_type = vals.size && vals.size < 2
        ? { operator: 'IN', values: [...vals] }
        : { operator: 'ALL', values: [] };
      continue;
    }
    if (dim.type === 'SELF' && matched.includes('SELF')) {
      rules.sales_person = { operator: 'SELF', values: [] };
      continue;
    }
    const values = dim.type === 'ENTITY'
      ? [...new Set(matched.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0))]
      : [...new Set(matched.map((v) => v.trim()).filter(Boolean))];
    rules[dim.key] = values.length ? { operator: 'IN', values } : { operator: 'ALL', values: [] };
  }
  return rules;
}

/** 从 data_rules 推导旧版 taskScope / carriers 字段，保证现有逻辑兼容 */
function legacyFromRules(rules) {
  const tt = rules?.task_type;
  let taskScope = 'ALL';
  if (tt?.operator === 'IN' && Array.isArray(tt.values) && tt.values.length === 1) {
    if (tt.values[0] === 'TRIAL') taskScope = 'TRIAL_ONLY';
    else if (tt.values[0] === 'DELIVERY') taskScope = 'DELIVERY_ONLY';
  }
  const cr = rules?.carrier_id;
  const carriers = cr?.operator === 'IN' && Array.isArray(cr.values)
    ? cr.values.map((v) => Number(v)).filter((n) => n > 0)
    : 'ALL';
  return { taskScope, carriers };
}

/** 规范化前端保存请求（同时兼容 data_rules 与旧版 carrier_all/carrier_ids/task_scope） */
function normalizeSaveRules(body = {}) {
  const rules = defaultRules();
  if (body.data_rules && typeof body.data_rules === 'object') {
    for (const dim of DATA_DIMENSIONS) {
      const rawRule = body.data_rules[dim.key];
      if (!rawRule || typeof rawRule !== 'object') continue;
      const op = String(rawRule.operator || 'ALL').toUpperCase();
      if (!dim.operators.includes(op) || op === 'ALL') {
        rules[dim.key] = { operator: 'ALL', values: [] };
      } else if (op === 'SELF') {
        rules[dim.key] = { operator: 'SELF', values: [] };
      } else if (op === 'IN') {
        const rawVals = Array.isArray(rawRule.values) ? rawRule.values : [];
        const values = dim.type === 'ENTITY'
          ? [...new Set(rawVals.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0))]
          : [...new Set(rawVals.map((v) => String(v ?? '').trim()).filter(Boolean))];
        rules[dim.key] = values.length ? { operator: 'IN', values } : { operator: 'ALL', values: [] };
      }
    }
    return rules;
  }

  // 兼容旧版 payload
  const carrierAll = Boolean(body.carrier_all);
  const carrierIds = [...new Set((body.carrier_ids || []).map((v) => Number(v)).filter((n) => n > 0))];
  if (!carrierAll && carrierIds.length) {
    rules.carrier_id = { operator: 'IN', values: carrierIds };
  }
  const scope = normalizeTaskScope(body.task_scope);
  if (scope === 'TRIAL_ONLY') rules.task_type = { operator: 'IN', values: ['TRIAL'] };
  else if (scope === 'DELIVERY_ONLY') rules.task_type = { operator: 'IN', values: ['DELIVERY'] };
  return rules;
}

/** 规则转换为 sys_role_data 待写入行 */
function rulesToRows(rules) {
  const rows = [];
  for (const dim of DATA_DIMENSIONS) {
    const rule = rules[dim.key] || { operator: 'ALL', values: [] };
    if (rule.operator === 'ALL') {
      rows.push([dim.dataType, '*']);
    } else if (rule.operator === 'SELF') {
      rows.push([dim.dataType, 'SELF']);
    } else if (rule.operator === 'IN' && Array.isArray(rule.values) && rule.values.length) {
      for (const val of rule.values) {
        rows.push([dim.dataType, String(val)]);
      }
    } else {
      rows.push([dim.dataType, '*']);
    }
  }
  return rows;
}

/** 加载目录给前端动态渲染 */
async function loadDimensionCatalog() {
  const [carriers, regionRows, factoryRows] = await Promise.all([
    query('SELECT id, carrier_name FROM carrier WHERE deleted = 0 AND status = 1 ORDER BY id'),
    query("SELECT DISTINCT region FROM shipping_task WHERE deleted = 0 AND region IS NOT NULL AND region <> '' ORDER BY region"),
    query("SELECT DISTINCT factory FROM shipping_task WHERE deleted = 0 AND factory IS NOT NULL AND factory <> '' ORDER BY factory"),
  ]);

  const dimensions = DATA_DIMENSIONS.map((dim) => {
    let options = dim.options || [];
    if (dim.optionsSource === 'carriers') {
      options = carriers.map((c) => ({ value: Number(c.id), label: c.carrier_name }));
    } else if (dim.optionsSource === 'distinct_region') {
      options = regionRows.map((r) => ({ value: r.region, label: r.region }));
    } else if (dim.optionsSource === 'distinct_factory') {
      options = factoryRows.map((r) => ({ value: r.factory, label: r.factory }));
    }
    return {
      key: dim.key,
      label: dim.label,
      desc: dim.desc,
      type: dim.type,
      operators: dim.operators,
      allLabel: dim.allLabel,
      allDesc: dim.allDesc,
      inLabel: dim.inLabel,
      inDesc: dim.inDesc,
      selfLabel: dim.selfLabel,
      selfDesc: dim.selfDesc,
      options,
    };
  });

  return { carriers, dimensions };
}

/**
 * 统一策略编译器：将角色 data_rules + X-Data-Scope 编译为 SQL WHERE 条件
 */
function compileDataScope({ req, where, params, alias = 't' }) {
  if (alias && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) {
    throw new Error('dataScope 过滤别名不正确');
  }
  const col = (name) => (alias === '' ? name : `${alias}.${name}`);

  const rules = req?.dataRules || defaultRules();
  const scopeHeader = req?.dataScope;

  // 若角色未限制 task_type，允许测试/演示 Header X-Data-Scope 生效
  const taskTypeRule = rules.task_type;
  if (taskTypeRule?.operator === 'IN' && taskTypeRule.values.length) {
    where.push(`${col('task_type')} IN (${taskTypeRule.values.map(() => '?').join(',')})`);
    params.push(...taskTypeRule.values);
  } else if (scopeHeader === 'TRIAL_ONLY' || scopeHeader === 'DELIVERY_ONLY') {
    where.push(`${col('task_type')} = ?`);
    params.push(scopeHeader === 'TRIAL_ONLY' ? 'TRIAL' : 'DELIVERY');
  }

  for (const dim of DATA_DIMENSIONS) {
    if (dim.key === 'task_type') continue;
    const rule = rules[dim.key];
    if (!rule || rule.operator === 'ALL') continue;
    if (rule.operator === 'IN') {
      if (!rule.values?.length) {
        where.push('1 = 0');
      } else {
        where.push(`${col(dim.column)} IN (${rule.values.map(() => '?').join(',')})`);
        params.push(...rule.values);
      }
    } else if (rule.operator === 'SELF') {
      const userName = String(req?.authUserName || '').trim();
      if (!userName) where.push('1 = 0');
      else {
        where.push(`${col(dim.column)} = ?`);
        params.push(userName);
      }
    }
  }
}

/** 写操作统一越权校验 */
function assertTaskInDataScope(req, task) {
  const rules = req?.dataRules || defaultRules();
  const scopeHeader = req?.dataScope;
  const type = task?.task_type || 'DELIVERY';

  const ttRule = rules.task_type;
  if (ttRule?.operator === 'IN' && ttRule.values.length && !ttRule.values.includes(type)) {
    throw errBiz('当前角色无权限操作该业务类型的任务');
  }
  if ((!ttRule || ttRule.operator === 'ALL') && scopeHeader === 'TRIAL_ONLY' && type !== 'TRIAL') {
    throw errBiz('无权限操作非试用车任务');
  }
  if ((!ttRule || ttRule.operator === 'ALL') && scopeHeader === 'DELIVERY_ONLY' && type !== 'DELIVERY') {
    throw errBiz('无权限操作非整车交付任务');
  }

  for (const dim of DATA_DIMENSIONS) {
    if (dim.key === 'task_type') continue;
    const rule = rules[dim.key];
    if (!rule || rule.operator === 'ALL') continue;
    const val = task?.[dim.column];
    if (rule.operator === 'IN') {
      const target = dim.type === 'ENTITY' ? Number(val) : String(val ?? '');
      if (!rule.values.includes(target)) {
        throw errBiz(`当前角色无权限操作该${dim.label}的任务`);
      }
    } else if (rule.operator === 'SELF') {
      const userName = String(req?.authUserName || '').trim();
      if (!userName || String(val ?? '') !== userName) {
        throw errBiz('当前角色仅可操作本人提交的任务');
      }
    }
  }
}

module.exports = {
  DATA_DIMENSIONS,
  DIMENSION_BY_KEY,
  normalizeTaskScope,
  defaultRules,
  parseRoleDataRows,
  legacyFromRules,
  normalizeSaveRules,
  rulesToRows,
  loadDimensionCatalog,
  compileDataScope,
  assertTaskInDataScope,
};
