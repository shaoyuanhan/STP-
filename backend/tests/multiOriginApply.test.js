const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveVehicleOrigin,
  originChanged,
  classifyRePush,
  chooseRouteMileage,
  batchDispatchSkipReason,
  shouldSyncDestination,
} = require('../src/services/taskOrigin');
const { resolvePreparationDays, predictedArriveTime } = require('../src/services/taskEstimate');

const header = {
  pickupArea: '安徽省|合肥市|包河区',
  pickupAddress: '合肥市包河区上海路88号',
  pickupContact: '刘海滨',
  pickupPhone: '17755101872',
  factory: '合肥工厂',
  storageLocation: '合肥成品库',
  shipLocation: '合肥库',
  startLongitude: 117.28,
  startLatitude: 31.86,
};

test('1. 一条任务只有一个起点，不同起点分成不同任务', () => {
  const hefei = resolveVehicleOrigin({ vin: 'A' }, header);
  const nanjing = resolveVehicleOrigin({
    vin: 'B',
    pickupAddress: '南京市江宁区诚信大道2111号',
    startLongitude: 118.84,
    startLatitude: 31.95,
  }, header);
  assert.equal(typeof hefei.pickupAddress, 'string');
  assert.notEqual(hefei.pickupAddress, nanjing.pickupAddress);
  assert.equal(nanjing.startLongitude, 118.84);
});

test('2. 保留计划里程，导航里程优先写入路线预算', () => {
  assert.equal(chooseRouteMileage(425.5, 400), 425.5);
  assert.equal(chooseRouteMileage(null, 400), 400);
  assert.equal(chooseRouteMileage(null, null), null);
});

test('3. 不同起点可以进同一批次', () => {
  const hefei = { status: 'WAIT_DISPATCH', pickup_address: '合肥市包河区上海路88号' };
  const nanjing = { status: 'WAIT_DISPATCH', pickup_address: '南京市江宁区诚信大道2111号' };
  assert.equal(batchDispatchSkipReason(hefei), null);
  assert.equal(batchDispatchSkipReason(nanjing), null);
  assert.match(batchDispatchSkipReason({ status: 'IN_TRANSIT', pickup_address: '南京' }), /仅「待派单」可派单/);
});

test('4. 联系人、电话、工厂、存放地点跟着车辆起点，缺了用申请头', () => {
  const own = resolveVehicleOrigin({
    pickupContact: '严军江',
    pickupPhone: '15188819100',
    factory: '肥西江淮工厂',
    storageLocation: '肥西库',
  }, header);
  assert.equal(own.pickupContact, '严军江');
  assert.equal(own.pickupPhone, '15188819100');
  assert.equal(own.factory, '肥西江淮工厂');
  assert.equal(own.storageLocation, '肥西库');
  assert.equal(own.pickupAddress, header.pickupAddress);

  const fallback = resolveVehicleOrigin({}, header);
  assert.equal(fallback.pickupContact, '刘海滨');
  assert.equal(fallback.factory, '合肥工厂');
  assert.equal(fallback.storageLocation, '合肥成品库');
});

test('5. 改终点只同步同一申请下仍待派单的其他任务', () => {
  const source = { id: 1, apply_no: 'APPLY-1', status: 'WAIT_DISPATCH' };
  assert.equal(shouldSyncDestination(source, { id: 2, apply_no: 'APPLY-1', status: 'WAIT_DISPATCH', deleted: 0 }), true);
  assert.equal(shouldSyncDestination(source, { id: 3, apply_no: 'APPLY-1', status: 'DISPATCHED', deleted: 0 }), false);
  assert.equal(shouldSyncDestination(source, { id: 4, apply_no: 'APPLY-2', status: 'WAIT_DISPATCH', deleted: 0 }), false);
  assert.equal(shouldSyncDestination(source, { id: 1, apply_no: 'APPLY-1', status: 'WAIT_DISPATCH', deleted: 0 }), false);
  assert.equal(shouldSyncDestination({ id: 1, apply_no: null }, { id: 2, apply_no: null, status: 'WAIT_DISPATCH' }), false);
});

test('6. 车辆报文上的提车地址和坐标优先于申请头', () => {
  const origin = resolveVehicleOrigin({
    pickupAddress: '南京市江宁区诚信大道2111号',
    pickupArea: '江苏省|南京市|江宁区',
    startLongitude: 118.84,
    startLatitude: 31.95,
  }, header);
  assert.equal(origin.pickupAddress, '南京市江宁区诚信大道2111号');
  assert.equal(origin.pickupArea, '江苏省|南京市|江宁区');
  assert.equal(origin.startLongitude, 118.84);
  assert.equal(origin.startLatitude, 31.95);
});

test('7. 待派单起点变化要反馈异常且不覆盖；起点没变或其他状态只跳过', () => {
  const stored = {
    status: 'WAIT_DISPATCH',
    pickup_area: '安徽省|合肥市|包河区',
    pickup_address: '合肥市包河区上海路88号',
    start_longitude: '117.280000',
    start_latitude: '31.860000',
  };
  const same = {
    pickupArea: '安徽省|合肥市|包河区',
    pickupAddress: '合肥市包河区上海路88号',
    startLongitude: 117.28,
    startLatitude: 31.86,
  };
  const moved = { ...same, pickupAddress: '南京市江宁区诚信大道2111号', startLongitude: 118.84, startLatitude: 31.95 };
  assert.equal(originChanged(stored, same), false);
  assert.equal(classifyRePush(stored, same), 'skip');
  assert.equal(originChanged(stored, moved), true);
  assert.equal(classifyRePush(stored, moved), 'exception');
  assert.equal(classifyRePush({ ...stored, status: 'IN_TRANSIT' }, moved), 'skip');
  assert.equal(classifyRePush(null, moved), 'create');
});

test('8. 一次手工提交共用一个终点，每台车可以有自己的起点和联系人', () => {
  const delivery = { deliveryAddress: '安亭镇墨玉南路888号', deliveryArea: '上海市|上海市|嘉定区' };
  const plans = [
    { origin: resolveVehicleOrigin({}, header), delivery },
    {
      origin: resolveVehicleOrigin({
        pickup: { address: '南京市江宁区诚信大道2111号', contact: '马晓峰', phone: '13911110004' },
      }, header),
      delivery,
    },
  ];
  assert.equal(plans[0].delivery, plans[1].delivery);
  assert.equal(plans[0].origin.pickupAddress, '合肥市包河区上海路88号');
  assert.equal(plans[1].origin.pickupAddress, '南京市江宁区诚信大道2111号');
  assert.equal(plans[1].origin.pickupContact, '马晓峰');
  assert.equal(plans[0].origin.pickupContact, '刘海滨');
});

test('9. 准备天数按每台车自己的提车地区：合肥或临沂 1 天，其他 2 天', () => {
  assert.equal(resolvePreparationDays('安徽省合肥市'), 1);
  assert.equal(resolvePreparationDays('山东省临沂市'), 1);
  assert.equal(resolvePreparationDays('江苏省南京市'), 2);
  assert.equal(
    predictedArriveTime('2026-01-01 08:00:00', 500, '安徽省合肥市', '江苏省南京市'),
    '2026-01-03 08:00:00',
  );
  assert.equal(
    predictedArriveTime('2026-01-01 08:00:00', 500, '江苏省南京市', '浙江省杭州市'),
    '2026-01-04 08:00:00',
  );
});
