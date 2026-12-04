/**
 * 承运商里程阶梯运费计算引擎
 * 计价口径：全额阶梯（计划运费 = 里程 × 对应里程区间单价，四舍五入保留 2 位小数）
 * 区间边界：第一档含 0（[0, max]），后续档左开右闭（(min, max]），max 为 null 表示无上限
 */
const { query } = require('./db');
const { errParam } = require('./helpers');

/** 默认计费标准在 carrier_freight_rule 表中的虚拟承运商 ID（0 表示全局默认阶梯模板） */
const DEFAULT_CARRIER_ID = 0;

/** 默认计费标准模板（与需求标准一致，数据库未配置时兜底） */
const DEFAULT_FREIGHT_RULES = [
  { min_mileage: 0, max_mileage: 200, unit_price: 3.3 },
  { min_mileage: 200, max_mileage: 500, unit_price: 3.2 },
  { min_mileage: 500, max_mileage: 1000, unit_price: 3.1 },
  { min_mileage: 1000, max_mileage: 1500, unit_price: 3.0 },
  { min_mileage: 1500, max_mileage: 2000, unit_price: 2.9 },
  { min_mileage: 2000, max_mileage: null, unit_price: 2.8 },
];

let tableReady = false;
/** 确保承运商计费规则表存在（幂等） */
async function ensureFreightRuleTable() {
  if (tableReady) return;
  await query(`
    CREATE TABLE IF NOT EXISTS carrier_freight_rule (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
      carrier_id BIGINT UNSIGNED NOT NULL COMMENT '承运商ID',
      min_mileage DECIMAL(10,2) NOT NULL DEFAULT 0.00 COMMENT '起始里程(km)',
      max_mileage DECIMAL(10,2) DEFAULT NULL COMMENT '截止里程(km),NULL表示无上限(以上)',
      unit_price DECIMAL(10,2) NOT NULL COMMENT '上游单价(元/km)',
      sort_order INT NOT NULL DEFAULT 0 COMMENT '排序',
      status TINYINT NOT NULL DEFAULT 1 COMMENT '状态:1-启用,0-停用',
      create_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      update_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
      deleted TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
      PRIMARY KEY (id),
      KEY idx_carrier_id (carrier_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='承运商里程阶梯运费规则表'
  `);
  tableReady = true;
}

/** 格式化区间描述，如 "200以内" / "200-500" / "2000以上" */
function formatRuleLabel(rule) {
  const min = Number(rule.min_mileage);
  const max = rule.max_mileage == null ? null : Number(rule.max_mileage);
  if (min === 0 && max != null) return `${max}以内`;
  if (max == null) return `${min}以上`;
  return `${min}-${max}`;
}

/** 校验并归一化阶梯规则列表 */
function normalizeFreightRules(rawRules) {
  if (!Array.isArray(rawRules)) throw errParam('计费规则必须为数组');
  if (!rawRules.length) return [];

  const parsed = rawRules.map((item, idx) => {
    const min = Number(item.min_mileage ?? item.minMileage ?? 0);
    const rawMax = item.max_mileage ?? item.maxMileage;
    const max = rawMax === '' || rawMax === null || rawMax === undefined ? null : Number(rawMax);
    const price = Number(item.unit_price ?? item.unitPrice);

    if (!Number.isFinite(min) || min < 0) {
      throw errParam(`第 ${idx + 1} 档起始里程必须为不小于 0 的数字`);
    }
    if (max !== null && (!Number.isFinite(max) || max <= min)) {
      throw errParam(`第 ${idx + 1} 档截止里程必须大于起始里程`);
    }
    if (!Number.isFinite(price) || price <= 0) {
      throw errParam(`第 ${idx + 1} 档上游单价必须为大于 0 的数字`);
    }
    return {
      min_mileage: Number(min.toFixed(2)),
      max_mileage: max === null ? null : Number(max.toFixed(2)),
      unit_price: Number(price.toFixed(2)),
    };
  });

  parsed.sort((a, b) => a.min_mileage - b.min_mileage);

  for (let i = 0; i < parsed.length - 1; i++) {
    const cur = parsed[i];
    const next = parsed[i + 1];
    if (cur.max_mileage === null) {
      throw errParam(`第 ${i + 1} 档已设置无上限（以上），不能再配置更高里程区间`);
    }
    if (next.min_mileage < cur.max_mileage) {
      throw errParam(`里程区间存在重叠：${formatRuleLabel(cur)} 与 ${formatRuleLabel(next)}`);
    }
  }

  return parsed.map((r, idx) => ({ ...r, sort_order: idx + 1 }));
}

/** 根据阶梯规则与里程计算计划运费 */
function calculateFreightByRules(mileage, rules) {
  const m = Number(mileage);
  if (!Number.isFinite(m) || m <= 0 || !Array.isArray(rules) || !rules.length) {
    return null;
  }
  const sorted = [...rules].sort((a, b) => Number(a.min_mileage) - Number(b.min_mileage));
  const hit = sorted.find((r) => {
    const min = Number(r.min_mileage);
    const max = r.max_mileage == null ? null : Number(r.max_mileage);
    const lowerOk = min === 0 ? m >= 0 : m > min;
    const upperOk = max === null || m <= max;
    return lowerOk && upperOk;
  });
  if (!hit) return null;

  const unitPrice = Number(hit.unit_price);
  const planFreight = Number((m * unitPrice).toFixed(2));
  return {
    mileage: Number(m.toFixed(2)),
    unit_price: Number(unitPrice.toFixed(2)),
    min_mileage: Number(hit.min_mileage),
    max_mileage: hit.max_mileage == null ? null : Number(hit.max_mileage),
    rule_label: formatRuleLabel(hit),
    plan_freight: planFreight,
  };
}

/** 读取承运商启用的计费规则（支持普通 query 或事务 conn） */
async function getCarrierFreightRules(carrierId, conn) {
  await ensureFreightRuleTable();
  const sql = `
    SELECT id, carrier_id, min_mileage, max_mileage, unit_price, sort_order, status
      FROM carrier_freight_rule
     WHERE carrier_id = ? AND deleted = 0 AND status = 1
     ORDER BY sort_order ASC, min_mileage ASC, id ASC`;
  if (conn) {
    const [rows] = await conn.query(sql, [carrierId]);
    return rows;
  }
  return query(sql, [carrierId]);
}

/** 按承运商ID与里程计算计划运费（未配置规则或里程无效时返回 null） */
async function calcCarrierPlanFreight(carrierId, mileage, conn) {
  if (!carrierId || mileage === null || mileage === undefined || mileage === '') return null;
  const m = Number(mileage);
  if (!Number.isFinite(m) || m <= 0) return null;
  const rules = await getCarrierFreightRules(carrierId, conn);
  if (!rules.length) return null;
  return calculateFreightByRules(m, rules);
}

/** 读取全局默认阶梯规则（carrier_id = 0；数据库未配置时回退代码默认模板） */
async function getDefaultFreightRules(conn) {
  const rows = await getCarrierFreightRules(DEFAULT_CARRIER_ID, conn);
  if (rows.length) return rows;
  return DEFAULT_FREIGHT_RULES.map((r, i) => ({
    ...r,
    sort_order: i + 1,
  }));
}

/** 按默认阶梯模板计算计划运费（CRM 未传运费、编辑起终点重算等无承运商场景使用） */
async function calcDefaultPlanFreight(mileage, conn) {
  if (mileage === null || mileage === undefined || mileage === '') return null;
  const m = Number(mileage);
  if (!Number.isFinite(m) || m <= 0) return null;
  const rules = await getDefaultFreightRules(conn);
  return calculateFreightByRules(m, rules);
}

/** 到达后按实际里程计算实际运费：优先承运商阶梯规则，无专属规则时回退全局默认阶梯规则 */
async function calcActualFreight(carrierId, actualMileage, conn) {
  if (actualMileage === null || actualMileage === undefined || actualMileage === '') return null;
  const m = Number(actualMileage);
  if (!Number.isFinite(m) || m <= 0) return null;
  if (carrierId) {
    const byCarrier = await calcCarrierPlanFreight(carrierId, m, conn);
    if (byCarrier) return byCarrier;
  }
  return calcDefaultPlanFreight(m, conn);
}

module.exports = {
  DEFAULT_CARRIER_ID,
  DEFAULT_FREIGHT_RULES,
  ensureFreightRuleTable,
  formatRuleLabel,
  normalizeFreightRules,
  calculateFreightByRules,
  getCarrierFreightRules,
  getDefaultFreightRules,
  calcCarrierPlanFreight,
  calcDefaultPlanFreight,
  calcActualFreight,
};
