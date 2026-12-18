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
    allDesc: '可查看并操作整车销售、试用车与验证车全部数据',
    inLabel: '指定业务类型',
    inDesc: '仅限查看下方勾选的业务类型数据',
    options: [
      { value: 'DELIVERY', label: '整车销售' },
      { value: 'TRIAL', label: '试用车' },
      { value: 'VALIDATION', label: '验证车' },
    ],
  },
  {
    key: 'carrier_id',
    dataType: 'CARRIER',
    label: '承运商',
    desc: '控制可查看的承运商及待派单任务范围',
    column: 'carrier_id',
    type: 'ENTITY',
    operators: ['ALL', 'IN'],
    allLabel: '全部承运商',
    allDesc: '不限制承运商，可查看全部承运商及待派单运单',
    inLabel: '指定承运商',
    inDesc: '仅限查看下方所选承运商（或待派单）关联的运单数据',
    optionsSource: 'carriers',
  },
];

const DIMENSION_BY_KEY = new Map(DATA_DIMENSIONS.map((d) => [d.key, d]));

function normalizeTaskScope(value) {
  const raw = String(value ?? '').trim().toUpperCase();
  if (raw === 'TRIAL') return 'TRIAL_ONLY';
  if (raw === 'DELIVERY') return 'DELIVERY_ONLY';
  if (raw === 'VALIDATION') return 'VALIDATION_ONLY';
  if (raw === 'TRIAL_ONLY' || raw === 'DELIVERY_ONLY' || raw === 'VALIDATION_ONLY') return raw;
  return 'ALL';
}

function defaultRules() {
  const rules = {};
  for (const dim of DATA_DIMENSIONS) {
    rules[dim.key] = { operator: 'ALL', values: [] };
  }
  return rules;
}

/** 未配置数据权限时的默认兜底规则：全部维度无权限 */
function noneRules() {
  const rules = {};
  for (const dim of DATA_DIMENSIONS) {
    rules[dim.key] = { operator: 'NONE', values: [] };
  }
  return rules;
}

/** 从 sys_role_data 行解析为标准 data_rules 结构（未配置维度默认 NONE 无权限） */
function parseRoleDataRows(rows = []) {
  const rules = noneRules();
  for (const dim of DATA_DIMENSIONS) {
    const matched = rows.filter((r) => r.data_type === dim.dataType).map((r) => String(r.data_value));
    if (!matched.length || matched.includes('NONE')) {
      rules[dim.key] = { operator: 'NONE', values: [] };
      continue;
    }
    if (matched.includes('*') || matched.includes('ALL')) {
      rules[dim.key] = { operator: 'ALL', values: [] };
      continue;
    }
    if (dim.key === 'task_type') {
      const vals = new Set();
      for (const v of matched) {
        if (v === 'TRIAL_ONLY' || v === 'TRIAL') vals.add('TRIAL');
        else if (v === 'DELIVERY_ONLY' || v === 'DELIVERY') vals.add('DELIVERY');
        else if (v === 'VALIDATION_ONLY' || v === 'VALIDATION') vals.add('VALIDATION');
      }
      rules.task_type = !vals.size
        ? { operator: 'NONE', values: [] }
        : vals.size < dim.options.length
          ? { operator: 'IN', values: [...vals] }
          : { operator: 'ALL', values: [] };
      continue;
    }
    if (dim.type === 'SELF' && matched.includes('SELF')) {
      rules.sales_person = { operator: 'SELF', values: [] };
      continue;
    }
    const values = dim.type === 'ENTITY'
      ? [...new Set(matched.map((v) => (v === 'UNASSIGNED' ? 'UNASSIGNED' : Number(v))).filter((v) => v === 'UNASSIGNED' || (Number.isFinite(v) && v > 0)))]
      : [...new Set(matched.map((v) => v.trim()).filter(Boolean))];
    rules[dim.key] = values.length ? { operator: 'IN', values } : { operator: 'NONE', values: [] };
  }
  return rules;
}

/** 多角色数据权限合并（取并集） */
function mergeDataRules(rulesList = []) {
  if (!rulesList.length) return noneRules();
  const merged = noneRules();
  for (const dim of DATA_DIMENSIONS) {
    const dimRules = rulesList.map((r) => r?.[dim.key]).filter(Boolean);
    if (dimRules.some((r) => r.operator === 'ALL')) {
      merged[dim.key] = { operator: 'ALL', values: [] };
      continue;
    }
    const inValues = [];
    for (const r of dimRules) {
      if (r.operator === 'IN' && Array.isArray(r.values)) {
        inValues.push(...r.values);
      }
    }
    const uniqueIn = [...new Set(inValues)];
    if (uniqueIn.length) {
      if (dim.key === 'task_type' && uniqueIn.length >= (dim.options?.length || 2)) {
        merged[dim.key] = { operator: 'ALL', values: [] };
      } else {
        merged[dim.key] = { operator: 'IN', values: uniqueIn };
      }
      continue;
    }
    if (dimRules.some((r) => r.operator === 'SELF')) {
      merged[dim.key] = { operator: 'SELF', values: [] };
      continue;
    }
    merged[dim.key] = { operator: 'NONE', values: [] };
  }
  return merged;
}

/** 从 data_rules 推导旧版 taskScope / carriers 字段，保证现有逻辑兼容 */
function legacyFromRules(rules) {
  const tt = rules?.task_type;
  let taskScope = 'ALL';
  if (tt?.operator === 'NONE') {
    taskScope = 'NONE';
  } else if (tt?.operator === 'IN' && Array.isArray(tt.values) && tt.values.length === 1) {
    if (tt.values[0] === 'TRIAL') taskScope = 'TRIAL_ONLY';
    else if (tt.values[0] === 'DELIVERY') taskScope = 'DELIVERY_ONLY';
    else if (tt.values[0] === 'VALIDATION') taskScope = 'VALIDATION_ONLY';
  }
  const cr = rules?.carrier_id;
  let carriers = 'ALL';
  if (cr?.operator === 'NONE') {
    carriers = [];
  } else if (cr?.operator === 'IN' && Array.isArray(cr.values)) {
    carriers = cr.values.map((v) => Number(v)).filter((n) => n > 0);
  }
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
      if (op === 'NONE') {
        rules[dim.key] = { operator: 'NONE', values: [] };
      } else if (!dim.operators.includes(op) || op === 'ALL') {
        rules[dim.key] = { operator: 'ALL', values: [] };
      } else if (op === 'SELF') {
        rules[dim.key] = { operator: 'SELF', values: [] };
      } else if (op === 'IN') {
        const rawVals = Array.isArray(rawRule.values) ? rawRule.values : [];
        const values = dim.type === 'ENTITY'
          ? [...new Set(rawVals.map((v) => (v === 'UNASSIGNED' ? 'UNASSIGNED' : Number(v))).filter((v) => v === 'UNASSIGNED' || (Number.isFinite(v) && v > 0)))]
          : [...new Set(rawVals.map((v) => String(v ?? '').trim()).filter(Boolean))];
        rules[dim.key] = values.length ? { operator: 'IN', values } : { operator: 'NONE', values: [] };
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
  else if (scope === 'VALIDATION_ONLY') rules.task_type = { operator: 'IN', values: ['VALIDATION'] };
  return rules;
}

/** 规则转换为 sys_role_data 待写入行 */
function rulesToRows(rules) {
  const rows = [];
  for (const dim of DATA_DIMENSIONS) {
    const rule = rules[dim.key] || { operator: 'NONE', values: [] };
    if (rule.operator === 'NONE') {
      continue;
    }
    if (rule.operator === 'ALL') {
      rows.push([dim.dataType, '*']);
    } else if (rule.operator === 'SELF') {
      rows.push([dim.dataType, 'SELF']);
    } else if (rule.operator === 'IN' && Array.isArray(rule.values) && rule.values.length) {
      for (const val of rule.values) {
        rows.push([dim.dataType, String(val)]);
      }
    }
  }
  return rows;
}

/** 加载目录给前端动态渲染 */
async function loadDimensionCatalog() {
  const carriers = await query('SELECT id, carrier_name FROM carrier WHERE deleted = 0 AND status = 1 ORDER BY id');

  const dimensions = DATA_DIMENSIONS.map((dim) => {
    let options = dim.options || [];
    if (dim.optionsSource === 'carriers') {
      options = [
        { value: 'UNASSIGNED', label: '未分配承运商（待派单）' },
        ...carriers.map((c) => ({ value: Number(c.id), label: c.carrier_name })),
      ];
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
  if (taskTypeRule?.operator === 'NONE') {
    where.push('1 = 0');
  } else if (taskTypeRule?.operator === 'IN') {
    if (!taskTypeRule.values?.length) {
      where.push('1 = 0');
    } else {
      where.push(`${col('task_type')} IN (${taskTypeRule.values.map(() => '?').join(',')})`);
      params.push(...taskTypeRule.values);
    }
  } else if (scopeHeader === 'TRIAL_ONLY' || scopeHeader === 'DELIVERY_ONLY' || scopeHeader === 'VALIDATION_ONLY') {
    where.push(`${col('task_type')} = ?`);
    params.push(scopeHeader === 'TRIAL_ONLY' ? 'TRIAL' : (scopeHeader === 'VALIDATION_ONLY' ? 'VALIDATION' : 'DELIVERY'));
  }

  const allowUnassigned = Boolean(req?.allowUnassigned);

  for (const dim of DATA_DIMENSIONS) {
    if (dim.key === 'task_type' || dim.type === 'BOOLEAN') continue;
    const rule = rules[dim.key];
    if (!rule || rule.operator === 'ALL') continue;
    if (dim.key === 'carrier_id') {
      const hasUnassigned = rule.operator === 'IN' && Array.isArray(rule.values) && rule.values.includes('UNASSIGNED');
      const carrierIds = rule.operator === 'IN' && Array.isArray(rule.values)
        ? rule.values.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0)
        : [];
      const canNull = allowUnassigned || hasUnassigned;
      if (rule.operator === 'NONE' || (rule.operator === 'IN' && !carrierIds.length && !hasUnassigned)) {
        where.push(canNull ? `${col(dim.column)} IS NULL` : '1 = 0');
      } else if (rule.operator === 'IN') {
        if (!carrierIds.length) {
          where.push(canNull ? `${col(dim.column)} IS NULL` : '1 = 0');
        } else {
          const inSql = `${col(dim.column)} IN (${carrierIds.map(() => '?').join(',')})`;
          where.push(canNull ? `(${inSql} OR ${col(dim.column)} IS NULL)` : inSql);
          params.push(...carrierIds);
        }
      }
      continue;
    }
    if (rule.operator === 'NONE') {
      where.push('1 = 0');
    } else if (rule.operator === 'IN') {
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
  if (ttRule?.operator === 'NONE') {
    throw errBiz('当前角色暂未配置业务类型数据权限');
  }
  if (ttRule?.operator === 'IN' && (!ttRule.values.length || !ttRule.values.includes(type))) {
    throw errBiz('当前角色无权限操作该业务类型的任务');
  }
  if ((!ttRule || ttRule.operator === 'ALL') && scopeHeader === 'TRIAL_ONLY' && type !== 'TRIAL') {
    throw errBiz('无权限操作非试用车任务');
  }
  if ((!ttRule || ttRule.operator === 'ALL') && scopeHeader === 'DELIVERY_ONLY' && type !== 'DELIVERY') {
    throw errBiz('无权限操作非整车销售任务');
  }
  if ((!ttRule || ttRule.operator === 'ALL') && scopeHeader === 'VALIDATION_ONLY' && type !== 'VALIDATION') {
    throw errBiz('无权限操作非验证车任务');
  }

  const allowUnassigned = Boolean(req?.allowUnassigned);

  for (const dim of DATA_DIMENSIONS) {
    if (dim.key === 'task_type' || dim.type === 'BOOLEAN') continue;
    const rule = rules[dim.key];
    if (!rule || rule.operator === 'ALL') continue;
    const val = task?.[dim.column];
    if (dim.key === 'carrier_id' && val == null) {
      if (allowUnassigned || (rule.operator === 'IN' && Array.isArray(rule.values) && rule.values.includes('UNASSIGNED'))) continue;
      throw errBiz('当前角色无权限操作待派单（未分配承运商）任务');
    }
    if (rule.operator === 'NONE') {
      throw errBiz(`当前角色暂未配置${dim.label}数据权限`);
    }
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
  noneRules,
  parseRoleDataRows,
  mergeDataRules,
  legacyFromRules,
  normalizeSaveRules,
  rulesToRows,
  loadDimensionCatalog,
  compileDataScope,
  assertTaskInDataScope,
};
