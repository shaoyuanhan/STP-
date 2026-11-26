-- 手工创建发运任务：来源、建单时库存、电子签策略；订单号与申请号可空。
-- uk_order_no 保留。MySQL 唯一索引允许多个 NULL，不允许多个空字符串。
DROP PROCEDURE IF EXISTS stp_migrate_20261126_manual_shipping_task;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261126_manual_shipping_task()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'task_source'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `task_source` VARCHAR(16) NOT NULL DEFAULT 'CRM' COMMENT '任务来源:CRM-CRM下发,MANUAL-手工创建' AFTER `task_no`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'wms_stock_status'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `wms_stock_status` VARCHAR(16) DEFAULT NULL COMMENT '建单时WMS库存:IN_STOCK-在库,NO_STOCK-无库存' AFTER `status`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'wms_stock_checked_at'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `wms_stock_checked_at` DATETIME DEFAULT NULL COMMENT '建单时WMS库存查询时间' AFTER `wms_stock_status`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'need_esign'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `need_esign` TINYINT NOT NULL DEFAULT 1 COMMENT '是否需要电子签:1-提车后通知CRM创建,0-无库存免创建' AFTER `wms_stock_checked_at`;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'apply_no' AND IS_NULLABLE = 'NO'
  ) THEN
    ALTER TABLE `shipping_task`
      MODIFY COLUMN `apply_no` VARCHAR(64) DEFAULT NULL COMMENT 'CRM发运申请号,手工单可空';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'order_no' AND IS_NULLABLE = 'NO'
  ) THEN
    ALTER TABLE `shipping_task`
      MODIFY COLUMN `order_no` VARCHAR(64) DEFAULT NULL COMMENT '订单号,CRM单全局唯一;手工单可空,空值存NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND INDEX_NAME = 'idx_task_source'
  ) THEN
    ALTER TABLE `shipping_task` ADD INDEX `idx_task_source` (`task_source`, `status`);
  END IF;

  UPDATE `shipping_task` SET `task_source` = 'CRM' WHERE `task_source` IS NULL OR `task_source` = '';
  UPDATE `shipping_task` SET `need_esign` = 1 WHERE `task_source` = 'CRM' AND `need_esign` IS NULL;
END$$
DELIMITER ;

CALL stp_migrate_20261126_manual_shipping_task();
DROP PROCEDURE IF EXISTS stp_migrate_20261126_manual_shipping_task;
