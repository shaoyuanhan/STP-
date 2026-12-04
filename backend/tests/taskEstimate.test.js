const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resolvePreparationDays,
  predictedArriveTime,
  systemEstimatedArriveTime,
} = require('../src/services/taskEstimate');

test('提车市区含合肥或临沂时准备 1 天，其他城市准备 2 天', () => {
  assert.equal(resolvePreparationDays('安徽省合肥市', '山东省临沂市'), 1);
  assert.equal(resolvePreparationDays('安徽省|合肥市|包河区', '江苏省|南京市|江宁区'), 1);
  assert.equal(resolvePreparationDays('山东省|临沂市|兰山区', '安徽省|合肥市|包河区'), 1);
  assert.equal(resolvePreparationDays('安徽省合肥市', '江苏省南京市'), 1);
  assert.equal(resolvePreparationDays('山东省临沂市', '安徽省合肥市'), 1);
  assert.equal(resolvePreparationDays('上海市上海市', '浙江省杭州市'), 2);
  assert.equal(resolvePreparationDays('江苏省|南京市|合肥区'), 2);
  assert.equal(resolvePreparationDays('江苏省南京市合肥区'), 2);
});

test('合肥至临沂 500km 在准备 1 天与发运 1 天后到达', () => {
  assert.equal(
    predictedArriveTime('2026-01-01 08:00:00', 500, '安徽省合肥市', '山东省临沂市'),
    '2026-01-03 08:00:00',
  );
});

test('其他路线 500km 在准备 2 天与发运 1 天后到达', () => {
  assert.equal(
    predictedArriveTime('2026-01-01 08:00:00', 500, '上海市上海市', '浙江省杭州市'),
    '2026-01-04 08:00:00',
  );
});

test('发运时间按实际公里数除以 500km 每天换算', () => {
  assert.equal(
    predictedArriveTime('2026-01-01 08:00:00', 250, '上海市上海市', '浙江省杭州市'),
    '2026-01-03 20:00:00',
  );
});

test('公里数缺失或无效时不生成预测到达时间', () => {
  assert.equal(predictedArriveTime('2026-01-01 08:00:00', null, '合肥', '临沂'), null);
  assert.equal(predictedArriveTime('2026-01-01 08:00:00', 0, '合肥', '临沂'), null);
});

test('系统预计到达：合肥 500 公里计划里程为备车 1 天加在途 1 天', () => {
  assert.equal(
    systemEstimatedArriveTime('2026-01-01 08:00:30', 500, 1000, '安徽省合肥市'),
    '2026-01-03 08:00:30',
  );
});

test('系统预计到达：没有计划里程时用导航里程，其他地区备车 2 天', () => {
  assert.equal(
    systemEstimatedArriveTime('2026-01-01 08:00:00', null, 250, '上海市'),
    '2026-01-03 20:00:00',
  );
  assert.equal(
    systemEstimatedArriveTime('2026-01-01 08:00:00', 0, 500, '临沂市'),
    '2026-01-03 08:00:00',
  );
});

test('系统预计到达：里程算不出时留空', () => {
  assert.equal(systemEstimatedArriveTime('2026-01-01 08:00:00', null, null, '合肥'), null);
  assert.equal(systemEstimatedArriveTime('2026-01-01 08:00:00', 0, 0, '合肥'), null);
});
