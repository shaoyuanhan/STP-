const test = require('node:test');
const assert = require('node:assert/strict');
const { isDateOnly, parseDateTime, assertNotBefore } = require('../src/services/externalTime');

test('纯日期按本地日历日零点，不按 UTC 零点变成东八区 08:00', () => {
  assert.equal(isDateOnly('2026-11-30'), true);
  assert.equal(isDateOnly('2026-11-30 15:04:00'), false);
  assert.equal(parseDateTime('2026-11-30', '出库时间'), '2026-11-30 00:00:00');
  assert.equal(parseDateTime('2026-11-30 15:04:00', '出库时间'), '2026-11-30 15:04:00');
});

test('同天纯日期不早于当天下午的提车时间，前一天仍然拦截', () => {
  assert.doesNotThrow(() => {
    assertNotBefore('2026-11-30 00:00:00', '2026-11-30 15:04:00', {
      label: '出库时间',
      prevLabel: '提车发运时间',
      dateOnly: true,
    });
  });
  assert.throws(
    () => assertNotBefore('2026-11-29 00:00:00', '2026-11-30 15:04:00', {
      label: '出库时间',
      prevLabel: '提车发运时间',
      dateOnly: true,
    }),
    /不能早于/,
  );
});

test('带时分秒的出库时间仍按时间先后拦截', () => {
  assert.throws(
    () => assertNotBefore('2026-11-30 08:00:00', '2026-11-30 15:04:00', {
      label: '出库时间',
      prevLabel: '提车发运时间',
    }),
    /不能早于/,
  );
});
