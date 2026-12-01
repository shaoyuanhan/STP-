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
});
