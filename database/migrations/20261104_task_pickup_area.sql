DROP PROCEDURE IF EXISTS stp_migrate_20261104_task_pickup_area;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261104_task_pickup_area()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'pickup_area'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `pickup_area` VARCHAR(128) DEFAULT NULL COMMENT '提车地区,格式:省|市|区,CRM发运申请下发' AFTER `ship_method`;
  END IF;
END$$
DELIMITER ;

CALL stp_migrate_20261104_task_pickup_area();
DROP PROCEDURE IF EXISTS stp_migrate_20261104_task_pickup_area;
