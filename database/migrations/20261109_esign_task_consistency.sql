-- 电子签台账数据修复：签署状态全量透传 CRM 原文，不按任务状态推导签署状态；
-- 仅修复「记录存在时机」与取消联动存量：
--   A) 客户交接单（签方含「客户」）仅存在于司机到达后：任务状态 ∈ 已到达/已完结/已取消（取消前已到达），其余逻辑删除
--   B) 物流交接单（签方不含「客户」）仅存在于在途后：任务状态 ∈ 在途/已到达/已完结/已取消（取消前已在途），其余逻辑删除
--   C) 任务取消联动：已取消任务上的活跃明细（未完成签署且未更换）置「已取消」（对齐 PRD 取消联动口径）
--   D) 任务已完结：非已完成签署/已更换的明细统一置「已完成签署」，签署时间取任务完结时间（车已交付，交接单理应已签）
--   E) 客户交接单为三方单据，进度态误挂两方物流口径「深向-物流-待物流签署」→ 三方口径「深向-物流-客户-待物流签署」
-- 已完成签署 + 任务已取消（取消前已签完的历史终态）与「已更换」明细保留，不视为不一致。
-- 幂等可重复执行。

-- A) 客户交接单：未到达即存在 → 逻辑删除
UPDATE `esign_record` e
JOIN `shipping_task` t ON t.id = e.task_id AND t.deleted = 0
SET e.deleted = 1, e.update_name = '数据修复'
WHERE e.deleted = 0
  AND e.sign_party LIKE '%客户%'
  AND t.status NOT IN ('ARRIVED', 'FINISHED', 'CANCELLED');

-- B) 物流交接单：未在途即存在 → 逻辑删除
UPDATE `esign_record` e
JOIN `shipping_task` t ON t.id = e.task_id AND t.deleted = 0
SET e.deleted = 1, e.update_name = '数据修复'
WHERE e.deleted = 0
  AND (e.sign_party IS NULL OR e.sign_party NOT LIKE '%客户%')
  AND t.status NOT IN ('IN_TRANSIT', 'ARRIVED', 'FINISHED', 'CANCELLED');

-- C) 取消联动修复：已取消任务上的活跃明细 → 已取消
UPDATE `esign_record` e
JOIN `shipping_task` t ON t.id = e.task_id AND t.deleted = 0
SET e.sign_status = '已取消', e.sign_time = NULL, e.update_name = '数据修复'
WHERE e.deleted = 0 AND t.status = 'CANCELLED'
  AND e.sign_status NOT IN ('已取消', '已更换', '已完成签署');

-- D) 已完结任务：未完成签署 → 已完成签署（签署时间取任务完结时间）
UPDATE `esign_record` e
JOIN `shipping_task` t ON t.id = e.task_id AND t.deleted = 0
SET e.sign_status = '已完成签署',
    e.sign_time = COALESCE(e.sign_time, t.finish_time, NOW()),
    e.update_name = 'CRM 系统'
WHERE e.deleted = 0 AND t.status = 'FINISHED'
  AND e.sign_status NOT IN ('已完成签署', '已更换');

-- E) 客户交接单三方口径修正
UPDATE `esign_record` e
SET e.sign_status = '深向-物流-客户-待物流签署', e.update_name = '数据修复'
WHERE e.deleted = 0
  AND e.sign_party LIKE '%客户%'
  AND e.sign_status = '深向-物流-待物流签署';
