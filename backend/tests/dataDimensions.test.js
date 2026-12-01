const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseRoleDataRows,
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
    { data_type: 'REGION', data_value: '华东大区' },
    { data_type: 'SALES_PERSON', data_value: 'SELF' },
  ]);
  assert.deepEqual(rules.carrier_id, { operator: 'IN', values: [2, 5] });
  assert.deepEqual(rules.task_type, { operator: 'IN', values: ['TRIAL'] });
  assert.deepEqual(rules.region, { operator: 'IN', values: ['华东大区'] });
  assert.deepEqual(rules.factory, { operator: 'ALL', values: [] });
  assert.deepEqual(rules.sales_person, { operator: 'SELF', values: [] });
});

test('compileDataScope 统一生成多维度 SQL 条件', () => {
  const rules = normalizeSaveRules({
    data_rules: {
      task_type: { operator: 'IN', values: ['TRIAL'] },
      region: { operator: 'IN', values: ['华东大区', '华南大区'] },
      factory: { operator: 'IN', values: ['合肥工厂'] },
      sales_person: { operator: 'SELF', values: [] },
    },
  });
  const where = [];
  const params = [];
  compileDataScope({
    req: { dataRules: rules, authUserName: '张伟' },
    where,
    params,
    alias: 't',
  });
  assert.deepEqual(where, [
    't.task_type IN (?)',
    't.region IN (?,?)',
    't.factory IN (?)',
    't.sales_person = ?',
  ]);
  assert.deepEqual(params, ['TRIAL', '华东大区', '华南大区', '合肥工厂', '张伟']);

  const rows = rulesToRows(rules);
  assert.ok(rows.some(([t, v]) => t === 'TASK_TYPE' && v === 'TRIAL'));
  assert.ok(rows.some(([t, v]) => t === 'SALES_PERSON' && v === 'SELF'));
});

test('assertTaskInDataScope 越权校验覆盖全部维度', () => {
  const rules = normalizeSaveRules({
    data_rules: {
      task_type: { operator: 'IN', values: ['TRIAL'] },
      region: { operator: 'IN', values: ['华东大区'] },
    },
  });
  const req = { dataRules: rules };
  assert.doesNotThrow(() => assertTaskInDataScope(req, { task_type: 'TRIAL', region: '华东大区' }));
  assert.throws(() => assertTaskInDataScope(req, { task_type: 'DELIVERY', region: '华东大区' }), /业务类型/);
  assert.throws(() => assertTaskInDataScope(req, { task_type: 'TRIAL', region: '华北大区' }), /业务大区/);
});
