const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateArrivalActuals,
  buildArrivalActuals,
  payableFreight,
} = require('../src/services/taskActuals');
const { fullAddress } = require('../src/services/amapRoute');

test('详细地址已包含省市区时不重复拼接', () => {
  assert.equal(
    fullAddress('安徽省|合肥市|蜀山区', '安徽省合肥市蜀山区锦绣社区江淮重卡厂'),
    '安徽省合肥市蜀山区锦绣社区江淮重卡厂',
  );
  assert.equal(
    fullAddress('安徽省|合肥市|蜀山区', '锦绣社区江淮重卡厂'),
    '安徽省合肥市蜀山区锦绣社区江淮重卡厂',
  );
});

test('狮桥到达缺少坐标时拒绝', () => {
  assert.throws(() => validateArrivalActuals({}, true), /经度、纬度必填/);
  assert.throws(() => validateArrivalActuals({ longitude: 117 }, true), /经度、纬度必填/);
});

test('合法到达坐标与零异常费用可正常保存', () => {
  assert.deepEqual(
    validateArrivalActuals({ longitude: '117.28', latitude: '31.86' }, true),
    {
      longitude: 117.28,
      latitude: 31.86,
      exceptionFee: '0.00',
      exceptionDesc: null,
    },
  );
});

test('异常费用大于零时描述必填', () => {
  assert.throws(
    () => validateArrivalActuals({ longitude: 117, latitude: 31, exceptionFee: 20 }, true),
    /异常描述必填/,
  );
});

test('异常费用不能为负数且最多保留两位小数', () => {
  assert.throws(
    () => validateArrivalActuals({ longitude: 117, latitude: 31, exceptionFee: -1 }, true),
    /异常费用/,
  );
  assert.throws(
    () => validateArrivalActuals({ longitude: 117, latitude: 31, exceptionFee: '1.234' }, true),
    /最多两位小数/,
  );
});

test('异常费用独立校验并保留两位小数', () => {
  const result = validateArrivalActuals({
    longitude: 117,
    latitude: 31,
    exceptionFee: '20.5',
    exceptionDesc: '  等待装卸费用  ',
  }, true);
  assert.equal(result.exceptionFee, '20.50');
  assert.equal(result.exceptionDesc, '等待装卸费用');
});

test('应付总额由实际运费与异常费用相加且不互相覆盖', () => {
  assert.equal(payableFreight(1000, '20.50'), '1020.50');
  assert.equal(payableFreight('1000.00', 0), '1000.00');
});

test('司机到达未提供坐标时仍保留最新起点快照', async () => {
  const result = await buildArrivalActuals({
    pickup_address: '安徽省合肥市蜀山区最新提车地址',
    ship_location: '旧发运地点',
    start_longitude: '117.260000',
    start_latitude: '31.820000',
    delivery_address: '上海市嘉定区交付地址',
  }, { exceptionFee: 0 }, false);

  assert.equal(result.actualStartAddress, '安徽省合肥市蜀山区最新提车地址');
  assert.equal(result.actualStartLongitude, 117.26);
  assert.equal(result.actualStartLatitude, 31.82);
  assert.equal(result.actualEndAddress, '上海市嘉定区交付地址');
  assert.equal(result.actualMileage, null);
});
