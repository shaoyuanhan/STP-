const test = require('node:test');
const assert = require('node:assert/strict');

test('起点：手工单提车后用起点坐标，CRM 未出库仍为空', async () => {
  const { resolveOrigin } = require('../src/services/amapRoute');
  const manual = await resolveOrigin({
    task_source: 'MANUAL',
    status: 'IN_TRANSIT',
    ship_time: '2026-11-26 10:00:00',
    outbound_date: null,
    start_longitude: 117.2,
    start_latitude: 31.8,
  });
  const crm = await resolveOrigin({
    task_source: 'CRM',
    status: 'PICKED',
    ship_time: '2026-11-26 10:00:00',
    outbound_date: null,
    start_longitude: 117.2,
    start_latitude: 31.8,
  });
  assert.equal(manual, '117.2,31.8');
  assert.equal(crm, null);
});

test('CRM 建签外呼：缺省模拟成功，fail 开关模拟失败', async () => {
  delete process.env.CRM_ESIGN_CREATE_URL;
  const { postCrmEsign } = require('../src/services/esignCreate');
  process.env.CRM_ESIGN_CREATE_MOCK = 'fail';
  const failed = await postCrmEsign({ request_body: '{}' });
  delete process.env.CRM_ESIGN_CREATE_MOCK;
  const ok = await postCrmEsign({ request_body: '{}' });
  assert.equal(failed.success, false);
  assert.equal(ok.success, true);
});

test.after(async () => {
  const { pool } = require('../src/db');
  await pool.end();
});
