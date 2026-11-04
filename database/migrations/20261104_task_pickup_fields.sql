DROP PROCEDURE IF EXISTS stp_migrate_20261104_task_pickup_fields;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261104_task_pickup_fields()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'pickup_address'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `pickup_address` VARCHAR(255) DEFAULT NULL COMMENT '提车地点,CRM发运申请下发' AFTER `ship_method`,
      ADD COLUMN `pickup_contact` VARCHAR(64) DEFAULT NULL COMMENT '提车联系人,CRM发运申请下发' AFTER `pickup_address`,
      ADD COLUMN `pickup_phone` VARCHAR(20) DEFAULT NULL COMMENT '提车联系电话,CRM发运申请下发' AFTER `pickup_contact`;
  END IF;
END$$
DELIMITER ;

CALL stp_migrate_20261104_task_pickup_fields();
DROP PROCEDURE IF EXISTS stp_migrate_20261104_task_pickup_fields;
