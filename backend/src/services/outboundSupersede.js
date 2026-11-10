/**
 * 外呼记录取代标记：同业务类型＋业务单号存在更新的外呼记录时，
 * 旧记录已不代表当前业务意图，重试入口需禁用（PRD 4.3 第 6 条）。
 * 批量标记供列表一次查询完成，单条判断供详情使用。
 */
const { query } = require('../db');

async function markSuperseded(rows) {
  const pairs = new Map();
  rows.forEach((row) => {
    if (!row?.biz_type || !row?.biz_no) return;
    pairs.set(`${row.biz_type}||${row.biz_no}`, [row.biz_type, row.biz_no]);
  });
  if (!pairs.size) return rows;

  const conds = [];
  const params = [];
  pairs.forEach(([bizType, bizNo]) => {
    conds.push('(biz_type = ? AND biz_no = ?)');
    params.push(bizType, bizNo);
  });
  const latest = await query(
    `SELECT biz_type, biz_no, MAX(id) AS max_id FROM outbound_retry_record
     WHERE deleted = 0 AND (${conds.join(' OR ')}) GROUP BY biz_type, biz_no`,
    params
  );
  const latestMap = new Map(latest.map((r) => [`${r.biz_type}||${r.biz_no}`, Number(r.max_id)]));
  rows.forEach((row) => {
    const latestId = row?.biz_no ? latestMap.get(`${row.biz_type}||${row.biz_no}`) : undefined;
    row.superseded = latestId !== undefined && Number(row.id) < latestId;
  });
  return rows;
}

async function isSuperseded(row) {
  if (!row?.biz_no) return false;
  const [newer] = await query(
    `SELECT id FROM outbound_retry_record
     WHERE deleted = 0 AND biz_type = ? AND biz_no = ? AND id > ? LIMIT 1`,
    [row.biz_type, row.biz_no, row.id]
  );
  return Boolean(newer);
}

module.exports = { markSuperseded, isSuperseded };
