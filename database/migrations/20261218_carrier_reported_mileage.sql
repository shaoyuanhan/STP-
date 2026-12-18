-- 承运商申报里程字段迁移（shipping_task & freight_bill，幂等）
SET NAMES utf8mb4;

DROP PROCEDURE IF EXISTS stp_migrate_20261218_carrier_reported_mileage;
DELIMITER $$
CREATE PROCEDURE stp_migrate_20261218_carrier_reported_mileage()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'carrier_reported_mileage'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `carrier_reported_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT '承运商申报里程(km)' AFTER `actual_mileage`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'freight_bill' AND COLUMN_NAME = 'carrier_reported_mileage'
  ) THEN
    ALTER TABLE `freight_bill`
      ADD COLUMN `carrier_reported_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT '承运商申报里程(km)' AFTER `actual_mileage`;
  END IF;

  -- 为已到达演示验证车补齐承运商申报里程与申报运费，方便演示对账对比
  UPDATE `shipping_task`
     SET `carrier_reported_mileage` = COALESCE(`carrier_reported_mileage`, 442.50),
         `carrier_reported_freight` = COALESCE(`carrier_reported_freight`, 1550.00)
   WHERE `task_no` = 'FY202612189002';
END$$
DELIMITER ;

CALL stp_migrate_20261218_carrier_reported_mileage();
DROP PROCEDURE IF EXISTS stp_migrate_20261218_carrier_reported_mileage;
