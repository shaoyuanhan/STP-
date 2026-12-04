-- 运费模块标准化改造：
-- 1. shipping_task 增加 carrier_reported_freight（承运商到达回传运费）、actual_calc_freight（实际计算运费）
-- 2. freight_bill 增加 stp_plan_mileage（STP测算里程）、upstream_plan_freight（上游预计运费）、
--    stp_plan_freight（STP计算运费）、carrier_reported_freight（承运商到达回传运费）、actual_calc_freight（实际计算运费）
-- 命名去 CRM 化（upstream_* / stp_* / carrier_reported_* / actual_calc_*），兼容后续多业务线/多上游系统运单。
-- 在已选择目标数据库后执行；可重复执行。

DROP PROCEDURE IF EXISTS stp_migrate_20261202_freight_bill_standard_fields;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261202_freight_bill_standard_fields()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'carrier_reported_freight'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `carrier_reported_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '承运商到达回传运费(元)' AFTER `actual_freight`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'actual_calc_freight'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `actual_calc_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '实际计算运费(元,到达后按实际里程×计费标准计算)' AFTER `carrier_reported_freight`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'freight_bill' AND COLUMN_NAME = 'stp_plan_mileage'
  ) THEN
    ALTER TABLE `freight_bill`
      ADD COLUMN `stp_plan_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT 'STP测算里程(km)' AFTER `mileage`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'freight_bill' AND COLUMN_NAME = 'upstream_plan_freight'
  ) THEN
    ALTER TABLE `freight_bill`
      ADD COLUMN `upstream_plan_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '上游预计运费(元)' AFTER `actual_end_address`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'freight_bill' AND COLUMN_NAME = 'stp_plan_freight'
  ) THEN
    ALTER TABLE `freight_bill`
      ADD COLUMN `stp_plan_freight` DECIMAL(12,2) DEFAULT NULL COMMENT 'STP计算运费(元)' AFTER `upstream_plan_freight`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'freight_bill' AND COLUMN_NAME = 'carrier_reported_freight'
  ) THEN
    ALTER TABLE `freight_bill`
      ADD COLUMN `carrier_reported_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '承运商到达回传运费(元)' AFTER `plan_freight`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'freight_bill' AND COLUMN_NAME = 'actual_calc_freight'
  ) THEN
    ALTER TABLE `freight_bill`
      ADD COLUMN `actual_calc_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '实际计算运费(元)' AFTER `carrier_reported_freight`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'freight_bill' AND COLUMN_NAME = 'pending_freight'
  ) THEN
    ALTER TABLE `freight_bill`
      ADD COLUMN `pending_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '对账前待核运费(元),确认对账时写入结算实际运费' AFTER `actual_calc_freight`;
  END IF;

  ALTER TABLE `shipping_task`
    MODIFY `actual_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '结算实际运费(元),仅确认对账时写入,不包含异常费用';

  ALTER TABLE `shipping_task_vehicle`
    MODIFY `actual_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '结算实际运费(元),仅确认对账时写入';

  ALTER TABLE `freight_bill`
    MODIFY `start_location` VARCHAR(255) DEFAULT NULL COMMENT '起始详细地址',
    MODIFY `end_location` VARCHAR(255) DEFAULT NULL COMMENT '讫地详细地址',
    MODIFY `actual_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '结算实际运费(元),仅确认对账时写入';

  -- 回填历史运费单字段
  UPDATE freight_bill f
    JOIN shipping_task t ON t.id = f.task_id
     SET f.stp_plan_mileage = COALESCE(f.stp_plan_mileage, t.route_mileage),
         f.upstream_plan_freight = COALESCE(f.upstream_plan_freight, CASE WHEN t.task_source = 'MANUAL' THEN NULL ELSE t.crm_plan_freight END),
         f.stp_plan_freight = COALESCE(f.stp_plan_freight, f.plan_freight, t.plan_freight),
         f.start_location = COALESCE(NULLIF(TRIM(t.pickup_address), ''), NULLIF(TRIM(t.ship_location), ''), f.start_location),
         f.end_location = COALESCE(NULLIF(TRIM(t.delivery_address), ''), NULLIF(TRIM(t.delivery_area), ''), f.end_location)
   WHERE f.deleted = 0;

  -- 新字段上线前的到达日志已记录承运商回传金额，按最后一次有效到达记录回填原值。
  UPDATE shipping_task t
    JOIN task_status_log sl ON sl.id = (
      SELECT MAX(x.id)
        FROM task_status_log x
       WHERE x.task_id = t.id
         AND x.deleted = 0
         AND x.to_status = 'ARRIVED'
         AND x.remark REGEXP '实际运费[[:space:]]*[0-9]+([.][0-9]+)?'
    )
     SET t.carrier_reported_freight = CAST(REGEXP_REPLACE(
       REGEXP_SUBSTR(sl.remark, '实际运费[[:space:]]*[0-9]+([.][0-9]+)?'),
       '[^0-9.]', ''
     ) AS DECIMAL(12,2))
   WHERE t.carrier_reported_freight IS NULL;

  UPDATE freight_bill f
    JOIN shipping_task t ON t.id = f.task_id
     SET f.carrier_reported_freight = t.carrier_reported_freight
   WHERE f.deleted = 0
     AND f.carrier_reported_freight IS NULL
     AND t.carrier_reported_freight IS NOT NULL;

  -- 旧版把上游运费直接复制为 STP 计算运费；仅修正尚未生成实际计算运费的历史单据。
  UPDATE freight_bill f
    JOIN shipping_task t ON t.id = f.task_id
    LEFT JOIN shipping_task_vehicle v ON v.task_id = t.id AND v.deleted = 0
    LEFT JOIN carrier_freight_rule sr
      ON sr.carrier_id = f.carrier_id AND sr.deleted = 0 AND sr.status = 1
     AND ((sr.min_mileage = 0 AND f.stp_plan_mileage >= 0) OR (sr.min_mileage > 0 AND f.stp_plan_mileage > sr.min_mileage))
     AND (sr.max_mileage IS NULL OR f.stp_plan_mileage <= sr.max_mileage)
    LEFT JOIN carrier_freight_rule sdr
      ON sdr.carrier_id = 0 AND sdr.deleted = 0 AND sdr.status = 1
     AND ((sdr.min_mileage = 0 AND f.stp_plan_mileage >= 0) OR (sdr.min_mileage > 0 AND f.stp_plan_mileage > sdr.min_mileage))
     AND (sdr.max_mileage IS NULL OR f.stp_plan_mileage <= sdr.max_mileage)
     SET f.stp_plan_freight = ROUND(f.stp_plan_mileage * COALESCE(
           sr.unit_price, sdr.unit_price,
           CASE
             WHEN f.stp_plan_mileage <= 200 THEN 3.30
             WHEN f.stp_plan_mileage <= 500 THEN 3.20
             WHEN f.stp_plan_mileage <= 1000 THEN 3.10
             WHEN f.stp_plan_mileage <= 1500 THEN 3.00
             WHEN f.stp_plan_mileage <= 2000 THEN 2.90
             ELSE 2.80
           END
         ), 2),
         f.plan_freight = f.stp_plan_freight,
         t.plan_freight = f.stp_plan_freight,
         v.plan_freight = f.stp_plan_freight
   WHERE f.deleted = 0
     AND f.actual_calc_freight IS NULL
     AND f.stp_plan_mileage > 0
     AND f.upstream_plan_freight IS NOT NULL
     AND f.stp_plan_freight = f.upstream_plan_freight
     AND f.plan_freight = f.upstream_plan_freight;

  -- 有实际里程即可按承运商规则补算实际计算运费；无匹配专属规则时回退默认阶梯。
  UPDATE freight_bill f
    JOIN shipping_task t ON t.id = f.task_id
    LEFT JOIN carrier_freight_rule ar
      ON ar.carrier_id = f.carrier_id AND ar.deleted = 0 AND ar.status = 1
     AND ((ar.min_mileage = 0 AND f.actual_mileage >= 0) OR (ar.min_mileage > 0 AND f.actual_mileage > ar.min_mileage))
     AND (ar.max_mileage IS NULL OR f.actual_mileage <= ar.max_mileage)
    LEFT JOIN carrier_freight_rule adr
      ON adr.carrier_id = 0 AND adr.deleted = 0 AND adr.status = 1
     AND ((adr.min_mileage = 0 AND f.actual_mileage >= 0) OR (adr.min_mileage > 0 AND f.actual_mileage > adr.min_mileage))
     AND (adr.max_mileage IS NULL OR f.actual_mileage <= adr.max_mileage)
     SET f.actual_calc_freight = COALESCE(t.actual_calc_freight, ROUND(f.actual_mileage * COALESCE(
           ar.unit_price, adr.unit_price,
           CASE
             WHEN f.actual_mileage <= 200 THEN 3.30
             WHEN f.actual_mileage <= 500 THEN 3.20
             WHEN f.actual_mileage <= 1000 THEN 3.10
             WHEN f.actual_mileage <= 1500 THEN 3.00
             WHEN f.actual_mileage <= 2000 THEN 2.90
             ELSE 2.80
           END
         ), 2)),
         t.actual_calc_freight = f.actual_calc_freight
   WHERE f.deleted = 0
     AND f.actual_calc_freight IS NULL
     AND f.actual_mileage > 0;

  UPDATE shipping_task t
    JOIN freight_bill f ON f.task_id = t.id
     SET t.actual_calc_freight = f.actual_calc_freight
   WHERE f.deleted = 0
     AND t.actual_calc_freight IS NULL
     AND f.actual_calc_freight IS NOT NULL;

  -- 待对账单不写结算实际运费；已有人工调整先保留为待核金额，确认对账时再写入。
  UPDATE freight_bill f
    JOIN freight_adjust_log l ON l.id = (
      SELECT MAX(x.id)
        FROM freight_adjust_log x
       WHERE x.freight_bill_id = f.id AND x.deleted = 0
    )
     SET f.pending_freight = l.after_freight
   WHERE f.deleted = 0
     AND f.reconcile_status = 0;

  UPDATE freight_bill
     SET actual_freight = NULL
   WHERE deleted = 0
     AND reconcile_status = 0;
  UPDATE shipping_task t
    JOIN freight_bill f ON f.task_id = t.id AND f.deleted = 0
     SET t.actual_freight = CASE WHEN f.reconcile_status = 1 THEN f.actual_freight ELSE NULL END;

  UPDATE shipping_task_vehicle v
    JOIN freight_bill f ON f.task_id = v.task_id AND f.deleted = 0
     SET v.actual_freight = CASE WHEN f.reconcile_status = 1 THEN f.actual_freight ELSE NULL END
   WHERE v.deleted = 0;
END$$
DELIMITER ;

CALL stp_migrate_20261202_freight_bill_standard_fields();
DROP PROCEDURE IF EXISTS stp_migrate_20261202_freight_bill_standard_fields;
