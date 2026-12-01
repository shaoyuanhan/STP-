-- 试用车车辆明细补充车牌号字段 plate_no
DROP PROCEDURE IF EXISTS stp_migrate_20261201_vehicle_plate_no;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261201_vehicle_plate_no()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task_vehicle' AND COLUMN_NAME = 'plate_no'
  ) THEN
    ALTER TABLE `shipping_task_vehicle`
      ADD COLUMN `plate_no` VARCHAR(24) DEFAULT NULL COMMENT '车牌号（试用车）' AFTER `vin`;
  END IF;
END$$
DELIMITER ;

CALL stp_migrate_20261201_vehicle_plate_no();
DROP PROCEDURE IF EXISTS stp_migrate_20261201_vehicle_plate_no;
