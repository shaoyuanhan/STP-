const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseRoleDataRows,
  mergeDataRules,
  normalizeSaveRules,
  rulesToRows,
  compileDataScope,
  assertTaskInDataScope,
} = require('../src/services/dataDimensions');

test('parseRoleDataRows 兼容旧版 CARRIER/TASK_TYPE 并解析多维度规则', () => {
  const rules = parseRoleDataRows([
    { data_type: 'CARRIER', data_value: '2' },
    { data_type: 'CARRIER', data_value: '5' },
    { data_type: 'TASK_TYPE', data_value: 'TRIAL_ONLY' },
  ]);
  assert.deepEqual(rules.carrier_id, { operator: 'IN', values: [2, 5] });
  assert.deepEqual(rules.task_type, { operator: 'IN', values: ['TRIAL'] });
});

test('compileDataScope 统一生成多维度 SQL 条件', () => {
  const rules = normalizeSaveRules({
    data_rules: {
      task_type: { operator: 'IN', values: ['TRIAL'] },
      carrier_id: { operator: 'IN', values: [1, 3] },
    },
  });
  const where = [];
  const params = [];
  compileDataScope({
    req: { dataRules: rules },
    where,
    params,
    alias: 't',
  });
  assert.deepEqual(where, [
    't.task_type IN (?)',
    't.carrier_id IN (?,?)',
  ]);
  assert.deepEqual(params, ['TRIAL', 1, 3]);

  const rows = rulesToRows(rules);
  assert.ok(rows.some(([t, v]) => t === 'TASK_TYPE' && v === 'TRIAL'));
  assert.ok(rows.some(([t, v]) => t === 'CARRIER' && v === '1'));
});

test('assertTaskInDataScope 越权校验覆盖全部维度', () => {
  const rules = normalizeSaveRules({
    data_rules: {
      task_type: { operator: 'IN', values: ['TRIAL'] },
      carrier_id: { operator: 'IN', values: [2] },
    },
  });
  const req = { dataRules: rules };
  assert.doesNotThrow(() => assertTaskInDataScope(req, { task_type: 'TRIAL', carrier_id: 2 }));
  assert.throws(() => assertTaskInDataScope(req, { task_type: 'DELIVERY', carrier_id: 2 }), /业务类型/);
  assert.throws(() => assertTaskInDataScope(req, { task_type: 'TRIAL', carrier_id: 5 }), /承运商运单/);
  assert.throws(() => assertTaskInDataScope(req, { task_type: 'TRIAL', carrier_id: null }), /待派单/);
});

test('待派单可见（req.allowUnassigned）时放行 carrier_id IS NULL，否则保持不可见', () => {
  const rules = normalizeSaveRules({
    data_rules: {
      carrier_id: { operator: 'IN', values: [2] },
    },
  });
  const allowedReq = { dataRules: rules, allowUnassigned: true };
  const where = [];
  const params = [];
  compileDataScope({ req: allowedReq, where, params, alias: 't' });
  assert.ok(where.includes('(t.carrier_id IN (?) OR t.carrier_id IS NULL)'));
  assert.deepEqual(params, [2]);
  assert.doesNotThrow(() => assertTaskInDataScope(allowedReq, { task_type: 'DELIVERY', carrier_id: null }));
  assert.throws(() => assertTaskInDataScope(allowedReq, { task_type: 'DELIVERY', carrier_id: 5 }), /承运商运单/);

  const deniedReq = { dataRules: rules };
  const where2 = [];
  compileDataScope({ req: deniedReq, where: where2, params: [], alias: 't' });
  assert.ok(where2.includes('t.carrier_id IN (?)'));
  assert.throws(() => assertTaskInDataScope(deniedReq, { task_type: 'DELIVERY', carrier_id: null }), /待派单/);
});

test('未配置数据权限的角色默认兜底为 NONE（无数据权限）', () => {
  const rules = parseRoleDataRows([]);
  assert.deepEqual(rules.task_type, { operator: 'NONE', values: [] });
  assert.deepEqual(rules.carrier_id, { operator: 'NONE', values: [] });

  const where = [];
  const params = [];
  compileDataScope({ req: { dataRules: rules }, where, params, alias: 't' });
  assert.deepEqual(where, ['1 = 0', '1 = 0']);
  assert.deepEqual(params, []);

  assert.throws(() => assertTaskInDataScope({ dataRules: rules }, { task_type: 'TRIAL', carrier_id: 1 }), /暂未配置/);
});

test('待派单任务 BOOLEAN 维度：解析、保存落库与多角色并集', () => {
  const visible = normalizeSaveRules({
    data_rules: {
      carrier_id: { operator: 'IN', values: [2] },
      wait_dispatch_visible: { operator: 'ALL', values: [] },
    },
  });
  assert.deepEqual(visible.wait_dispatch_visible, { operator: 'ALL', values: [] });
  const rows = rulesToRows(visible);
  assert.ok(rows.some(([t, v]) => t === 'WAIT_DISPATCH' && v === '*'));

  const parsed = parseRoleDataRows(rows.map(([data_type, data_value]) => ({ data_type, data_value })));
  assert.deepEqual(parsed.wait_dispatch_visible, { operator: 'ALL', values: [] });
  assert.deepEqual(parsed.carrier_id, { operator: 'IN', values: [2] });

  const hidden = normalizeSaveRules({
    data_rules: { wait_dispatch_visible: { operator: 'NONE', values: [] } },
  });
  assert.deepEqual(hidden.wait_dispatch_visible, { operator: 'NONE', values: [] });
  assert.ok(!rulesToRows(hidden).some(([t]) => t === 'WAIT_DISPATCH'));
  assert.deepEqual(parseRoleDataRows([]).wait_dispatch_visible, { operator: 'NONE', values: [] });

  const merged = mergeDataRules([hidden, visible]);
  assert.deepEqual(merged.wait_dispatch_visible, { operator: 'ALL', values: [] });
  assert.deepEqual(mergeDataRules([hidden, parseRoleDataRows([])]).wait_dispatch_visible, { operator: 'NONE', values: [] });
});

test('mergeDataRules 多角色数据权限取并集', () => {
  const roleA = parseRoleDataRows([
    { data_type: 'TASK_TYPE', data_value: 'TRIAL' },
    { data_type: 'CARRIER', data_value: '2' },
  ]);
  const roleB = parseRoleDataRows([
    { data_type: 'TASK_TYPE', data_value: 'DELIVERY' },
    { data_type: 'CARRIER', data_value: '5' },
  ]);
  const roleEmpty = parseRoleDataRows([]);

  const mergedAB = mergeDataRules([roleA, roleB]);
  assert.deepEqual(mergedAB.task_type, { operator: 'ALL', values: [] });
  assert.deepEqual(mergedAB.carrier_id, { operator: 'IN', values: [2, 5] });

  const mergedAEmpty = mergeDataRules([roleA, roleEmpty]);
  assert.deepEqual(mergedAEmpty.task_type, { operator: 'IN', values: ['TRIAL'] });
  assert.deepEqual(mergedAEmpty.carrier_id, { operator: 'IN', values: [2] });
});
