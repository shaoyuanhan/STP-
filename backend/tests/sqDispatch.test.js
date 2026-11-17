const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSQDispatchPayload } = require('../src/services/sqDispatch');

test('派单报文使用锁内最新任务行的起终点与坐标', () => {
  const latestTask = {
    task_no: 'TASK-001',
    order_no: 'ORDER-001',
    pickup_area: '安徽省合肥市蜀山区',
    pickup_address: '最新提车地址',
    pickup_contact: '最新提车联系人',
    pickup_phone: '13800000000',
    ship_location: '最新出库点',
    start_longitude: 117.2,
    start_latitude: 31.8,
    delivery_area: '山东省临沂市兰山区',
    delivery_address: '最新交付地址',
    receiver_name: '最新接车联系人',
    receiver_phone: '13900000000',
    end_longitude: 118.3,
    end_latitude: 35.1,
  };
  const payload = buildSQDispatchPayload(latestTask, { external_carrier_id: 'SQ-001' });

  assert.equal(payload.taskNo, 'TASK-001');
  assert.equal(payload.carrierNo, 'SQ-001');
  assert.equal(payload.pickupAddress, '最新提车地址');
  assert.equal(payload.deliveryAddress, '最新交付地址');
  assert.equal(payload.startLongitude, 117.2);
  assert.equal(payload.startLatitude, 31.8);
  assert.equal(payload.endLongitude, 118.3);
  assert.equal(payload.endLatitude, 35.1);
});

test('承运商外部编码缺失时回退承运商编码', () => {
  const payload = buildSQDispatchPayload(
    { task_no: 'TASK-002', pickup_address: '提车地址', delivery_address: '交付地址' },
    { carrier_code: 'CARRIER-002' },
  );
  assert.equal(payload.carrierNo, 'CARRIER-002');
});
