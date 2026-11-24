-- 电子签演示数据修复：主记录与流水对齐，并补充 ID 过期 / 拒签场景。
-- 拒签与 ID 过期均按现有 STP 叠加态落为「已过期/已废弃」，具体原因保留在 trigger_node。
-- 幂等：可重复执行，不重复插入电子签明细或流转步骤。

-- 旧演示数据的枚举别名统一到当前接口使用的状态字符串。
UPDATE esign_record
SET sign_status = CASE sign_status
  WHEN '深向-物流-待物流签署' THEN '深向-物流:待物流签署'
  WHEN '深向-物流-完成签署' THEN '深向-物流:已完成签署'
  WHEN '深向-物流-客户-待客户签署' THEN '深向-物流-客户:待客户签署'
  WHEN '深向-物流-客户-待物流签署' THEN '深向-物流-客户:待物流签署'
  WHEN '已更换' THEN '已过期/已废弃'
  ELSE sign_status
END
WHERE sign_status IN (
  '深向-物流-待物流签署', '深向-物流-完成签署',
  '深向-物流-客户-待客户签署', '深向-物流-客户-待物流签署', '已更换'
);

-- 旧状态名「已废弃」统一为「已过期/已废弃」（业务确认：过期与废弃同一终态，CRM 原文两词均落此状态）。
UPDATE esign_record SET sign_status = '已过期/已废弃', update_name = '数据修复' WHERE sign_status = '已废弃';
UPDATE esign_flow SET sign_status = '已过期/已废弃' WHERE sign_status = '已废弃';

-- ES202610140002 的最后一条流水已经完成客户签署，同步修复主记录及分步时间。
UPDATE esign_record
SET sign_status = '已完成签署',
    sign_time = '2026-11-10 09:30:00',
    logistics_sign_time = '2026-11-09 17:32:08',
    customer_sign_time = '2026-11-10 09:30:00',
    party_consignor = '深向',
    party_carrier = '安捷整车运输有限公司',
    party_customer = '济南明湖汽车贸易有限公司',
    update_name = '数据修复'
WHERE esign_id = 'ES202610140002'
  AND vin = 'LZXBCGH48P1D20010'
  AND deleted = 0;

-- 任务 12/13 用于客户签异常演示，先保证其物流签前置步骤已经完成。
UPDATE esign_record
SET sign_status = '深向-物流:已完成签署',
    sign_time = '2026-10-20 16:00:00',
    logistics_sign_time = '2026-10-20 16:00:00',
    party_consignor = '深向',
    party_carrier = '安捷整车运输有限公司',
    update_name = '数据修复'
WHERE esign_id = 'ES202610200001'
  AND vin = 'LZXBCGH48P1D20013'
  AND deleted = 0;

UPDATE esign_record
SET sign_status = '深向-物流:已完成签署',
    sign_time = '2026-11-09 17:32:08',
    logistics_sign_time = '2026-11-09 17:32:08',
    party_consignor = '深向',
    party_carrier = '安捷整车运输有限公司',
    update_name = '数据修复'
WHERE esign_id = 'ES202610200001'
  AND vin = 'LZXBCGH48P1D20014'
  AND deleted = 0;

-- 四条异常演示明细：物流签 ID 过期、物流签拒签、客户签 ID 过期、客户签拒签。
INSERT INTO esign_record
  (esign_id, task_id, task_no, vin, apply_no, sign_type, trigger_node, sign_party,
   party_consignor, party_carrier, party_customer, initiate_time, sign_status,
   sign_time, logistics_sign_time, customer_sign_time, create_name, create_time, update_name)
SELECT 'ES202611230101', 14, 'FY20261123101', 'LDEMO202611230001', 'DEMO-TRACK-APPLY-20261123-101',
       '物流电子签', '电子签 ID 过期', '狮桥物流股份有限公司', '深向', '狮桥物流股份有限公司', NULL,
       '2026-11-23 10:00:00', '已过期/已废弃', NULL, NULL, NULL, 'CRM 系统', '2026-11-23 10:00:00', 'CRM 系统'
WHERE NOT EXISTS (
  SELECT 1 FROM esign_record WHERE esign_id = 'ES202611230101' AND vin = 'LDEMO202611230001'
);

INSERT INTO esign_record
  (esign_id, task_id, task_no, vin, apply_no, sign_type, trigger_node, sign_party,
   party_consignor, party_carrier, party_customer, initiate_time, sign_status,
   sign_time, logistics_sign_time, customer_sign_time, create_name, create_time, update_name)
SELECT 'ES202611230102', 15, 'FY20261123102', 'LDEMO202611230002', 'DEMO-TRACK-APPLY-20261123-102',
       '物流电子签', '物流拒签', '狮桥物流股份有限公司', '深向', '狮桥物流股份有限公司', NULL,
       '2026-11-23 11:00:00', '已过期/已废弃', NULL, NULL, NULL, 'CRM 系统', '2026-11-23 11:00:00', 'CRM 系统'
WHERE NOT EXISTS (
  SELECT 1 FROM esign_record WHERE esign_id = 'ES202611230102' AND vin = 'LDEMO202611230002'
);

INSERT INTO esign_record
  (esign_id, task_id, task_no, vin, apply_no, sign_type, trigger_node, sign_party,
   party_consignor, party_carrier, party_customer, initiate_time, sign_status,
   sign_time, logistics_sign_time, customer_sign_time, create_name, create_time, update_name)
SELECT 'ES202610200002', 12, 'FY202610200001', 'LZXBCGH48P1D20013', 'APPLY-20261020-001',
       '客户电子签', '电子签 ID 过期', '安捷整车、客户', '深向', '安捷整车运输有限公司', '郑州中昊汽车贸易有限公司',
       '2026-10-20 16:10:00', '已过期/已废弃', NULL, '2026-10-20 17:00:00', NULL, 'CRM 系统', '2026-10-20 16:10:00', 'CRM 系统'
WHERE NOT EXISTS (
  SELECT 1 FROM esign_record WHERE esign_id = 'ES202610200002' AND vin = 'LZXBCGH48P1D20013'
);

INSERT INTO esign_record
  (esign_id, task_id, task_no, vin, apply_no, sign_type, trigger_node, sign_party,
   party_consignor, party_carrier, party_customer, initiate_time, sign_status,
   sign_time, logistics_sign_time, customer_sign_time, create_name, create_time, update_name)
SELECT 'ES202611090001', 13, 'FY202610200002', 'LZXBCGH48P1D20014', 'APPLY-20261020-001',
       '客户电子签', '客户拒签', '安捷整车、客户', '深向', '安捷整车运输有限公司', '郑州中昊汽车贸易有限公司',
       '2026-11-09 18:00:00', '已过期/已废弃', NULL, '2026-11-09 19:00:00', NULL, 'CRM 系统', '2026-11-09 18:00:00', 'CRM 系统'
WHERE NOT EXISTS (
  SELECT 1 FROM esign_record WHERE esign_id = 'ES202611090001' AND vin = 'LZXBCGH48P1D20014'
);

-- 兼容已执行过旧版脚本的环境：四条异常签及其旧终态流水统一改为已过期/已废弃。
UPDATE esign_record
SET sign_status = '已过期/已废弃'
WHERE sign_status = '已取消'
  AND (esign_id, vin) IN (
    ('ES202611230101', 'LDEMO202611230001'),
    ('ES202611230102', 'LDEMO202611230002'),
    ('ES202610200002', 'LZXBCGH48P1D20013'),
    ('ES202611090001', 'LZXBCGH48P1D20014')
  );

UPDATE esign_flow f
JOIN esign_record e
  ON e.id = f.esign_record_id AND e.esign_id = f.esign_id AND e.vin = f.vin
SET f.sign_status = '已过期/已废弃'
WHERE f.sign_status = '已取消'
  AND (e.esign_id, e.vin) IN (
    ('ES202611230101', 'LDEMO202611230001'),
    ('ES202611230102', 'LDEMO202611230002'),
    ('ES202610200002', 'LZXBCGH48P1D20013'),
    ('ES202611090001', 'LZXBCGH48P1D20014')
  );

-- 任务 11 运单取消联动的电子签统一到 PRD 状态集「已过期/已废弃」。
UPDATE esign_record
SET sign_status = '已过期/已废弃', update_name = '数据修复'
WHERE esign_id = 'ES202610120001'
  AND vin = 'LZXBCGH48P1D20012'
  AND sign_status = '已取消';

UPDATE esign_flow
SET sign_status = '已过期/已废弃'
WHERE esign_id = 'ES202610120001'
  AND vin = 'LZXBCGH48P1D20012'
  AND sign_status = '已取消';

-- 清理与主记录错挂的流水（esign_id/vin 与所属明细不一致的历史残留）。
DELETE f FROM esign_flow f
JOIN esign_record e ON e.id = f.esign_record_id
WHERE f.esign_id <> e.esign_id OR f.vin <> e.vin;

-- PRD 流转按写入顺序：异常签流水重建为「前置步骤 → 已过期/已废弃」的写入顺序。
DELETE FROM esign_flow
WHERE (esign_id, vin) IN (
  ('ES202611230101', 'LDEMO202611230001'),
  ('ES202611230102', 'LDEMO202611230002'),
  ('ES202610200002', 'LZXBCGH48P1D20013'),
  ('ES202611090001', 'LZXBCGH48P1D20014')
);

-- 修复目标签的完整流转（已有步骤不会重复写入）。
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e
JOIN (
  SELECT '深向-物流-客户:待物流签署' AS sign_status, '2026-10-15 18:45:00' AS event_time
  UNION ALL SELECT '深向-物流-客户:待客户签署', '2026-11-09 17:32:08'
  UNION ALL SELECT '已完成签署', '2026-11-10 09:30:00'
) steps
WHERE e.esign_id = 'ES202610140002' AND e.vin = 'LZXBCGH48P1D20010'
  AND NOT EXISTS (
    SELECT 1 FROM esign_flow f
    WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status
  );

-- 任务 12/13 物流签前置流转。
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e
JOIN (
  SELECT '深向-物流:待物流签署' AS sign_status, '2026-10-20 15:10:00' AS event_time
  UNION ALL SELECT '深向-物流:已完成签署', '2026-10-20 16:00:00'
) steps
WHERE e.esign_id = 'ES202610200001' AND e.vin = 'LZXBCGH48P1D20013'
  AND NOT EXISTS (
    SELECT 1 FROM esign_flow f
    WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status
  );

INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e
JOIN (
  SELECT '深向-物流:待物流签署' AS sign_status, '2026-10-20 15:10:00' AS event_time
  UNION ALL SELECT '深向-物流:已完成签署', '2026-11-09 17:32:08'
) steps
WHERE e.esign_id = 'ES202610200001' AND e.vin = 'LZXBCGH48P1D20014'
  AND NOT EXISTS (
    SELECT 1 FROM esign_flow f
    WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status
  );

-- 物流签 ID 过期：待物流签署 → 已过期/已废弃。
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e
JOIN (
  SELECT '深向-物流:待物流签署' AS sign_status, '2026-11-23 10:00:00' AS event_time
  UNION ALL SELECT '已过期/已废弃', '2026-11-23 18:00:00'
) steps
WHERE e.esign_id = 'ES202611230101' AND e.vin = 'LDEMO202611230001'
  AND NOT EXISTS (
    SELECT 1 FROM esign_flow f
    WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status
  );

-- 物流签拒签：待物流签署 → 已过期/已废弃。
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e
JOIN (
  SELECT '深向-物流:待物流签署' AS sign_status, '2026-11-23 11:00:00' AS event_time
  UNION ALL SELECT '已过期/已废弃', '2026-11-23 12:00:00'
) steps
WHERE e.esign_id = 'ES202611230102' AND e.vin = 'LDEMO202611230002'
  AND NOT EXISTS (
    SELECT 1 FROM esign_flow f
    WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status
  );

-- 客户签 ID 过期：待物流签署 → 待客户签署 → 已过期/已废弃。
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e
JOIN (
  SELECT '深向-物流-客户:待物流签署' AS sign_status, '2026-10-20 16:10:00' AS event_time
  UNION ALL SELECT '深向-物流-客户:待客户签署', '2026-10-20 17:00:00'
  UNION ALL SELECT '已过期/已废弃', '2026-10-21 09:00:00'
) steps
WHERE e.esign_id = 'ES202610200002' AND e.vin = 'LZXBCGH48P1D20013'
  AND NOT EXISTS (
    SELECT 1 FROM esign_flow f
    WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status
  );

-- 客户签拒签：待物流签署 → 待客户签署 → 已过期/已废弃。
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e
JOIN (
  SELECT '深向-物流-客户:待物流签署' AS sign_status, '2026-11-09 18:00:00' AS event_time
  UNION ALL SELECT '深向-物流-客户:待客户签署', '2026-11-09 19:00:00'
  UNION ALL SELECT '已过期/已废弃', '2026-11-10 09:00:00'
) steps
WHERE e.esign_id = 'ES202611090001' AND e.vin = 'LZXBCGH48P1D20014'
  AND NOT EXISTS (
    SELECT 1 FROM esign_flow f
    WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status
  );
