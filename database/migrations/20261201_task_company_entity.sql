-- 发运任务新增公司主体字段（CRM 下发，电子签委托方取值来源）
DROP PROCEDURE IF EXISTS stp_migrate_20261201_task_company_entity;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261201_task_company_entity()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'company_entity'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `company_entity` VARCHAR(128) DEFAULT NULL COMMENT '公司主体（CRM下发，电子签委托方）' AFTER `customer_name`;
  END IF;
END$$
DELIMITER ;

CALL stp_migrate_20261201_task_company_entity();
DROP PROCEDURE IF EXISTS stp_migrate_20261201_task_company_entity;
