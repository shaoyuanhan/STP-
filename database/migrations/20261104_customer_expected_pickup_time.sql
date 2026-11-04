DROP PROCEDURE IF EXISTS stp_migrate_20261104_customer_expected_pickup_time;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261104_customer_expected_pickup_time()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'customer_expected_pickup_time'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `customer_expected_pickup_time` DATETIME DEFAULT NULL COMMENT '客户预计提车时间,CRM发运申请下发' AFTER `end_latitude`;

    UPDATE `shipping_task`
    SET customer_expected_pickup_time = CAST(plan_pickup_date AS DATETIME)
    WHERE plan_pickup_date IS NOT NULL;
  END IF;

  ALTER TABLE `shipping_task`
    MODIFY COLUMN `plan_pickup_date` DATE DEFAULT NULL COMMENT '计划提车日期,承运商接单返回';
END$$
DELIMITER ;

CALL stp_migrate_20261104_customer_expected_pickup_time();
DROP PROCEDURE IF EXISTS stp_migrate_20261104_customer_expected_pickup_time;
