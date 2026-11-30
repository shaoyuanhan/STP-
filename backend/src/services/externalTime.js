/**
 * 外部接口时间：纯日期 YYYY-MM-DD 按本地日历日，不按 UTC 零点。
 * 带时分秒的值仍按时间先后比较；只有日期时只比较日历日，避免同天被误判为早于上一节点。
 */
const { errParam, errBiz } = require('../helpers');

function isDateOnly(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '').trim());
}

/** 时间入参解析：未传返回 null（交给 SQL 默认值），格式非法抛 A0001 */
function parseDateTime(v, label = '时间') {
  if (v === undefined || v === null || v === '') return null;
  const text = String(v).trim();
  if (isDateOnly(text)) return `${text} 00:00:00`;
  const d = new Date(text.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) throw errParam(`${label}格式不正确`);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 流程时间须向后：当前节点时间不得早于上一节点时间 */
function assertNotBefore(timeStr, prevTime, { label, prevLabel, dateOnly = false } = {}) {
  if (!timeStr || !prevTime) return;
  const prev = String(prevTime);
  if (dateOnly) {
    if (timeStr.slice(0, 10) < prev.slice(0, 10)) {
      throw errBiz(`${label}（${timeStr.slice(0, 10)}）不能早于${prevLabel}（${prev}）`);
    }
    return;
  }
  if (timeStr < prev) throw errBiz(`${label}（${timeStr}）不能早于${prevLabel}（${prev}）`);
}

module.exports = { isDateOnly, parseDateTime, assertNotBefore };
