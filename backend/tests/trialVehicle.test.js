const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { errorHandler, attachDataScope } = require('../src/helpers');
const { query, pool } = require('../src/db');
const { systemEstimatedArriveTime } = require('../src/services/taskEstimate');

const stamp = Date.now().toString(36);
const trialOrder = `TVTEST-${stamp}-T`;
const deliveryOrder = `TVTEST-${stamp}-D`;
const trialVin = 'LTESTTRAL00000001';
const deliveryVin = 'LTESTTRAL00000002';
const applyNo = `TVAPPLY${stamp}`.slice(0, 32);

function receiveBody(orderNo, vin, taskType) {
  const body = {
    applyNo,
    customerName: '试用车验收临时客户',
    receiverName: '试用接车人',
    receiverPhone: '13900139001',
    deliveryAddress: '山东省临沂市兰山区验收路 1 号',
    deliveryArea: '山东省|临沂市|兰山区',
    factory: '合肥工厂',
    storageLocation: '合肥库',
    shipLocation: '合肥提车点',
    pickupArea: '安徽省|合肥市|蜀山区',
    pickupAddress: '安徽省合肥市蜀山区验收路 8 号',
    pickupContact: '试用发运人',
    pickupPhone: '13700137001',
    mileage: 500,
    startLongitude: 117.227,
    startLatitude: 31.821,
    endLongitude: 118.356,
    endLatitude: 35.104,
    vehicles: [{
      orderNo,
      vin,
      shipLocation: '合肥提车点',
      vehicleModel: '验收车',
      mileage: 500,
    }],
  };
  if (taskType) body.taskType = taskType;
  return body;
}

function app() {
  const server = express();
  server.use(express.json());
  server.use(attachDataScope);
  server.use('/api/external', require('../src/routes/external'));
  server.use('/api/shipping-tasks', require('../src/routes/shippingTasks'));
  server.use('/api/tracking', require('../src/routes/tracking'));
  server.use('/api/freight-bills', require('../src/routes/freightBills'));
  server.use('/api/esign-records', require('../src/routes/esigns'));
  server.use('/api/stats', require('../src/routes/stats'));
  server.use(errorHandler);
  return server;
}

async function listen(expressApp) {
  const httpServer = await new Promise((resolve) => {
    const started = expressApp.listen(0, '127.0.0.1', () => resolve(started));
  });
  return httpServer;
}

async function call(port, method, path, { body, scope } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(scope ? { 'X-Data-Scope': scope } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json();
  return { status: response.status, json };
}

async function taskByOrder(orderNo) {
  const rows = await query(
    'SELECT * FROM shipping_task WHERE order_no = ? AND deleted = 0',
    [orderNo],
  );
  return rows[0];
}

function matchesPlanEta(stored, pickupArea) {
  const text = String(stored).slice(0, 19);
  const base = new Date(text.replace(' ', 'T'));
  const days = pickupArea.includes('合肥') || pickupArea.includes('临沂') ? 2 : 3;
  const dispatch = new Date(base.getTime() - days * 24 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  const dispatchText = `${dispatch.getFullYear()}-${pad(dispatch.getMonth() + 1)}-${pad(dispatch.getDate())} ${pad(dispatch.getHours())}:${pad(dispatch.getMinutes())}:${pad(dispatch.getSeconds())}`;
  return systemEstimatedArriveTime(dispatchText, 500, 9999, pickupArea) === text;
}

async function cleanup() {
  const tasks = await query(
    'SELECT id FROM shipping_task WHERE order_no IN (?, ?) OR apply_no = ?',
    [trialOrder, deliveryOrder, applyNo],
  );
  const ids = tasks.map((row) => row.id);
  if (!ids.length) return;
  const marks = ids.map(() => '?').join(',');
  const bills = await query(`SELECT id FROM freight_bill WHERE task_id IN (${marks})`, ids);
  if (bills.length) {
    const billMarks = bills.map(() => '?').join(',');
    await query(`DELETE FROM freight_adjust_log WHERE freight_bill_id IN (${billMarks})`, bills.map((row) => row.id));
  }
  await query(`DELETE FROM freight_bill WHERE task_id IN (${marks})`, ids);
  await query(`DELETE FROM esign_flow WHERE vin IN (?, ?)`, [trialVin, deliveryVin]);
  await query(`DELETE FROM esign_record WHERE task_id IN (${marks}) OR vin IN (?, ?)`, [...ids, trialVin, deliveryVin]);
  await query(`DELETE FROM task_status_log WHERE task_id IN (${marks})`, ids);
  await query(`DELETE FROM dispatch_record WHERE task_id IN (${marks})`, ids);
  await query(`DELETE FROM transport_track WHERE task_id IN (${marks})`, ids);
  await query(`DELETE FROM transport_exception WHERE task_id IN (${marks})`, ids);
  await query(`DELETE FROM shipping_task_vehicle WHERE task_id IN (${marks})`, ids);
  await query(`DELETE FROM shipping_task WHERE id IN (${marks})`, ids);
}

function clock(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

test('试用车主链路、拦截和数据权限', { timeout: 180000 }, async (t) => {
  const httpServer = await listen(app());
  const port = httpServer.address().port;
  t.after(async () => {
    await cleanup();
    await new Promise((resolve) => httpServer.close(resolve));
    await pool.end();
  });

  const carriers = await query(
    `SELECT c.id AS carrier_id, d.id AS driver_id
       FROM carrier c
       JOIN driver d ON d.carrier_id = c.id AND d.deleted = 0 AND d.status = 1
      WHERE c.deleted = 0 AND c.status = 1
      LIMIT 1`,
  );
  assert.ok(carriers.length, '本地库需要至少一家合作中的承运商和一名启用司机');
  const { carrier_id: carrierId, driver_id: driverId } = carriers[0];

  const trialReceive = await call(port, 'POST', '/api/external/shipping-tasks/receive', {
    body: receiveBody(trialOrder, trialVin, 'TRIAL'),
  });
  assert.equal(trialReceive.json.code, '00000', trialReceive.json.message);
  const trial = await taskByOrder(trialOrder);
  assert.equal(trial.task_type, 'TRIAL');
  assert.equal(trial.task_source, 'CRM');
  assert.equal(trial.status, 'WAIT_DISPATCH');
  assert.equal(Number(trial.mileage), 500);

  const deliveryReceive = await call(port, 'POST', '/api/external/shipping-tasks/receive', {
    body: receiveBody(deliveryOrder, deliveryVin),
  });
  assert.equal(deliveryReceive.json.code, '00000', deliveryReceive.json.message);
  const delivery = await taskByOrder(deliveryOrder);
  assert.equal(delivery.task_type, 'DELIVERY');

  const denied = await call(port, 'POST', '/api/shipping-tasks/dispatch', {
    scope: 'TRIAL_ONLY',
    body: { task_id: delivery.id, carrier_id: carrierId, version: delivery.version },
  });
  assert.equal(denied.json.code, 'A0002');
  assert.match(denied.json.message, /无权限/);
  assert.equal((await taskByOrder(deliveryOrder)).status, 'WAIT_DISPATCH');

  const trialDispatch = await call(port, 'POST', '/api/shipping-tasks/dispatch', {
    body: { task_id: trial.id, carrier_id: carrierId, version: trial.version },
  });
  assert.equal(trialDispatch.json.code, '00000', trialDispatch.json.message);
  const trialDispatched = await taskByOrder(trialOrder);
  assert.equal(trialDispatched.status, 'DISPATCHED');
  assert.ok(trialDispatched.system_estimated_arrive_time);
  assert.equal(
    trialDispatch.json.data.system_estimated_arrive_time,
    trialDispatched.system_estimated_arrive_time,
  );
  assert.equal(
    trialDispatch.json.data.dispatch_payload.systemEstimatedArriveTime,
    trialDispatched.system_estimated_arrive_time,
  );
  assert.equal(matchesPlanEta(trialDispatched.system_estimated_arrive_time, trialDispatched.pickup_area), true);

  const deliveryDispatch = await call(port, 'POST', '/api/shipping-tasks/dispatch', {
    body: { task_id: delivery.id, carrier_id: carrierId, version: delivery.version },
  });
  assert.equal(deliveryDispatch.json.code, '00000', deliveryDispatch.json.message);
  const deliveryDispatched = await taskByOrder(deliveryOrder);
  assert.equal(matchesPlanEta(deliveryDispatched.system_estimated_arrive_time, deliveryDispatched.pickup_area), true);

  const cancel = await call(port, 'POST', '/api/shipping-tasks/dispatch/cancel', {
    body: { task_id: delivery.id, reason: '调度调整', version: deliveryDispatched.version },
  });
  assert.equal(cancel.json.code, '00000', cancel.json.message);
  const deliveryCancelled = await taskByOrder(deliveryOrder);
  assert.equal(deliveryCancelled.status, 'WAIT_DISPATCH');
  assert.equal(deliveryCancelled.system_estimated_arrive_time, null);

  await query('UPDATE shipping_task SET mileage = NULL, route_mileage = NULL WHERE id = ?', [delivery.id]);
  const blankDispatch = await call(port, 'POST', '/api/shipping-tasks/dispatch', {
    body: { task_id: delivery.id, carrier_id: carrierId, version: deliveryCancelled.version },
  });
  assert.equal(blankDispatch.json.code, '00000', blankDispatch.json.message);
  assert.equal(blankDispatch.json.data.system_estimated_arrive_time, null);
  assert.equal((await taskByOrder(deliveryOrder)).system_estimated_arrive_time, null);
  const blankCancel = await call(port, 'POST', '/api/shipping-tasks/dispatch/cancel', {
    body: { task_id: delivery.id, reason: '其他', version: blankDispatch.json.data.version },
  });
  assert.equal(blankCancel.json.code, '00000', blankCancel.json.message);

  const acceptPlain = await call(port, 'POST', '/api/external/shipping-tasks/accept', {
    body: { orderNo: trialOrder, driverId, planPickupDate: '2026-12-01' },
  });
  assert.equal(acceptPlain.json.code, '00000', acceptPlain.json.message);
  assert.equal((await taskByOrder(trialOrder)).estimated_arrive_time, null);

  const acceptEta = await call(port, 'POST', '/api/external/shipping-tasks/accept', {
    body: {
      orderNo: trialOrder,
      driverId,
      planPickupDate: '2026-12-01',
      estimatedArriveTime: '2026-12-05 18:00:00',
    },
  });
  assert.equal(acceptEta.json.code, '00000', acceptEta.json.message);
  assert.equal(
    String((await taskByOrder(trialOrder)).estimated_arrive_time).slice(0, 19),
    '2026-12-05 18:00:00',
  );

  const now = new Date();
  const pickupAt = clock(new Date(now.getTime() - 3 * 60 * 60 * 1000));
  const arriveAt = clock(new Date(now.getTime() - 60 * 1000));
  const pickup = await call(port, 'POST', '/api/external/shipping-tasks/pickup', {
    body: { orderNo: trialOrder, actualPickupDate: pickupAt },
  });
  assert.equal(pickup.json.code, '00000', pickup.json.message);
  assert.equal(pickup.json.data.status, 'IN_TRANSIT');
  const logs = await query(
    `SELECT from_status, to_status, source FROM task_status_log
      WHERE task_id = ? AND to_status IN ('PICKED', 'IN_TRANSIT')
      ORDER BY id`,
    [trial.id],
  );
  assert.deepEqual(
    logs.map((row) => [row.from_status, row.to_status, row.source]),
    [
      ['CARRIER_ACCEPTED', 'PICKED', logs[0].source],
      ['PICKED', 'IN_TRANSIT', 'STP'],
    ],
  );
  assert.notEqual(logs[0].source, 'STP');

  const wms = await call(port, 'POST', '/api/external/wms/outbound-status', {
    body: { orderNo: trialOrder, outboundTime: pickupAt },
  });
  assert.equal(wms.status, 409);
  assert.equal(wms.json.code, 'D0001');
  assert.match(wms.json.message, /试用车任务无 WMS 出库交互/);
  assert.equal((await taskByOrder(trialOrder)).status, 'IN_TRANSIT');

  const esign = await call(port, 'POST', '/api/external/esign/sync', {
    body: {
      esignId: `TVESIGN${stamp}`,
      orderNo: trialOrder,
      vin: trialVin,
      signStatus: '深向-物流:待物流签署',
    },
  });
  assert.equal(esign.status, 409);
  assert.equal(esign.json.code, 'D0001');
  assert.match(esign.json.message, /试用车任务无需电子签/);

  await query(
    'UPDATE shipping_task SET status = \'IN_TRANSIT\', ship_time = ? WHERE id = ?',
    [pickupAt, delivery.id],
  );
  const freightNo = `TVF${stamp}`.slice(0, 32);
  await query(
    `INSERT INTO freight_bill
      (freight_no, task_id, task_no, carrier_id, plan_freight, actual_freight, reconcile_status, create_name, update_name)
     VALUES (?, ?, ?, ?, 100, 80, 0, '验收', '验收')`,
    [freightNo, delivery.id, delivery.task_no, carrierId],
  );
  const esignId = `TVDESIGN${stamp}`;
  await query(
    `INSERT INTO esign_record
      (esign_id, task_id, task_no, vin, apply_no, sign_status, create_name, update_name)
     VALUES (?, ?, ?, ?, ?, '深向-物流:待物流签署', '验收', '验收')`,
    [esignId, delivery.id, delivery.task_no, deliveryVin, applyNo],
  );

  const trialTasks = await call(port, 'GET', `/api/shipping-tasks?task_no=${trial.task_no}&size=10`, { scope: 'TRIAL_ONLY' });
  const hiddenTasks = await call(port, 'GET', `/api/shipping-tasks?task_no=${delivery.task_no}&size=10`, { scope: 'TRIAL_ONLY' });
  assert.equal(trialTasks.json.data.total, 1);
  assert.equal(trialTasks.json.data.list[0].task_type, 'TRIAL');
  assert.equal(hiddenTasks.json.data.total, 0);

  const hiddenDetail = await call(port, 'GET', `/api/shipping-tasks/${delivery.id}`, { scope: 'TRIAL_ONLY' });
  assert.equal(hiddenDetail.json.code, 'D0002');

  const trialTrack = await call(port, 'GET', `/api/tracking/tasks?scope=transit&task_no=${trial.task_no}&size=10`, { scope: 'TRIAL_ONLY' });
  const hiddenTrack = await call(port, 'GET', `/api/tracking/tasks?scope=transit&task_no=${delivery.task_no}&size=10`, { scope: 'TRIAL_ONLY' });
  assert.equal(trialTrack.json.data.total, 1);
  assert.equal(trialTrack.json.data.list[0].task_type, 'TRIAL');
  assert.equal(hiddenTrack.json.data.total, 0);

  const overview = await call(port, 'GET', '/api/tracking/overview?scope=transit', { scope: 'TRIAL_ONLY' });
  const overviewIds = overview.json.data.tasks.map((row) => Number(row.id));
  assert.equal(overviewIds.includes(Number(trial.id)), true);
  assert.equal(overviewIds.includes(Number(delivery.id)), false);

  const hiddenFreight = await call(port, 'GET', `/api/freight-bills?freight_no=${freightNo}&size=10`, { scope: 'TRIAL_ONLY' });
  assert.equal(hiddenFreight.json.data.total, 0);
  const [deliveryBill] = await query('SELECT id FROM freight_bill WHERE freight_no = ?', [freightNo]);
  const deniedReconcile = await call(port, 'POST', `/api/freight-bills/${deliveryBill.id}/reconcile`, { scope: 'TRIAL_ONLY' });
  assert.equal(deniedReconcile.json.code, 'A0002');

  const visibleEsign = await call(port, 'GET', `/api/esign-records?esign_id=${esignId}&ungrouped=1&size=10`);
  const hiddenEsign = await call(port, 'GET', `/api/esign-records?esign_id=${esignId}&ungrouped=1&size=10`, { scope: 'TRIAL_ONLY' });
  assert.equal(visibleEsign.json.data.total, 1);
  assert.equal(hiddenEsign.json.data.total, 0);

  const [trialCount] = await query("SELECT COUNT(*) AS n FROM shipping_task WHERE deleted = 0 AND task_type = 'TRIAL'");
  const stats = await call(port, 'GET', '/api/stats', { scope: 'TRIAL_ONLY' });
  assert.equal(stats.json.code, '00000');
  assert.equal(stats.json.data.task.total, Number(trialCount.n));
  assert.equal(stats.json.data.esignWaitSign, 0);
  const pending = await query(
    `SELECT COALESCE(SUM(f.actual_freight), 0) AS amount
       FROM freight_bill f
       JOIN shipping_task t ON t.id = f.task_id
      WHERE f.deleted = 0 AND f.reconcile_status = 0 AND t.task_type = 'TRIAL'`,
  );
  assert.equal(Number(stats.json.data.freightPending.amount), Number(pending[0].amount));

  const arrive = await call(port, 'POST', '/api/external/shipping-tasks/arrive', {
    body: {
      orderNo: trialOrder,
      arriveTime: arriveAt,
      longitude: 118.356,
      latitude: 35.104,
      locationDesc: '山东省临沂市兰山区验收路 1 号',
    },
  });
  assert.equal(arrive.json.code, '00000', arrive.json.message);
  assert.equal((await taskByOrder(trialOrder)).status, 'ARRIVED');

  const finish = await call(port, 'POST', '/api/external/shipping-tasks/finish', {
    body: { orderNo: trialOrder },
  });
  assert.equal(finish.json.code, '00000', finish.json.message);
  assert.equal((await taskByOrder(trialOrder)).status, 'FINISHED');

  const trialBills = await call(port, 'GET', `/api/freight-bills?task_no=${trial.task_no}&size=10`, { scope: 'TRIAL_ONLY' });
  assert.equal(trialBills.json.data.total >= 1, true);
  assert.equal(trialBills.json.data.list.every((row) => row.task_type === 'TRIAL'), true);

  // 新口径验证：taskType=2 数字枚举、无 factory/storageLocation/shipLocation/orderNo 可下发，且缺失起点/接车必填项报错
  const trialNoOrderVin = 'LTESTTRAL00000003';
  const missingContact = await call(port, 'POST', '/api/external/trial-tasks/receive', {
    body: {
      applyNo,
      taskType: 2,
      customerName: '试用车新口径客户',
      receiverName: '试用接车人',
      receiverPhone: '13900139001',
      deliveryArea: '山东省|临沂市|兰山区',
      deliveryAddress: '山东省临沂市兰山区验收路 1 号',
      pickupArea: '安徽省|合肥市|蜀山区',
      pickupAddress: '安徽省合肥市蜀山区验收路 8 号',
      startLongitude: 117.227,
      startLatitude: 31.821,
      endLongitude: 118.356,
      endLatitude: 35.104,
      vehicles: [{ vin: trialNoOrderVin, plateNo: '沪A22767D' }],
    },
  });
  assert.equal(missingContact.json.code, 'A0001');

  const trialNewReceive = await call(port, 'POST', '/api/external/trial-tasks/receive', {
    body: {
      applyNo,
      taskType: 2,
      customerName: '试用车新口径客户',
      receiverName: '试用接车人',
      receiverPhone: '13900139001',
      deliveryArea: '山东省|临沂市|兰山区',
      deliveryAddress: '山东省临沂市兰山区验收路 1 号',
      pickupArea: '安徽省|合肥市|蜀山区',
      pickupAddress: '安徽省合肥市蜀山区验收路 8 号',
      pickupContact: '试用发运人',
      pickupPhone: '13700137001',
      startLongitude: 117.227,
      startLatitude: 31.821,
      endLongitude: 118.356,
      endLatitude: 35.104,
      vehicles: [{ vin: trialNoOrderVin, plateNo: '沪A22767D' }],
    },
  });
  assert.equal(trialNewReceive.json.code, '00000', trialNewReceive.json.message);
  assert.equal(trialNewReceive.json.data.tasks[0].orderNo, null);
  assert.equal(trialNewReceive.json.data.tasks[0].created, true);
  const noOrderTaskNo = trialNewReceive.json.data.tasks[0].taskNo;

  // 同 applyNo + VIN 无 orderNo 幂等重推
  const trialNewIdem = await call(port, 'POST', '/api/external/trial-tasks/receive', {
    body: {
      applyNo,
      taskType: 2,
      customerName: '试用车新口径客户',
      receiverName: '试用接车人',
      receiverPhone: '13900139001',
      deliveryArea: '山东省|临沂市|兰山区',
      deliveryAddress: '山东省临沂市兰山区验收路 1 号',
      pickupArea: '安徽省|合肥市|蜀山区',
      pickupAddress: '安徽省合肥市蜀山区验收路 8 号',
      pickupContact: '试用发运人',
      pickupPhone: '13700137001',
      startLongitude: 117.227,
      startLatitude: 31.821,
      endLongitude: 118.356,
      endLatitude: 35.104,
      vehicles: [{ vin: trialNoOrderVin, plateNo: '沪A22767D' }],
    },
  });
  assert.equal(trialNewIdem.json.code, '00000', trialNewIdem.json.message);
  assert.equal(trialNewIdem.json.data.tasks[0].taskNo, noOrderTaskNo);
  assert.equal(trialNewIdem.json.data.tasks[0].created, false);
});
