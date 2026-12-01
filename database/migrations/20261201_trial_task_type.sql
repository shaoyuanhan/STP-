-- 试用车与整车共用 shipping_task：task_type 与 task_source 正交。
-- 已有任务默认 DELIVERY。系统预计到达时间在派单时写入，取消派单清空。
DROP PROCEDURE IF EXISTS stp_migrate_20261201_trial_task_type;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261201_trial_task_type()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'task_type'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `task_type` VARCHAR(16) NOT NULL DEFAULT 'DELIVERY' COMMENT '业务类型:DELIVERY-整车交付,TRIAL-试用车。与任务来源 task_source 正交' AFTER `task_source`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'system_estimated_arrive_time'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `system_estimated_arrive_time` DATETIME DEFAULT NULL COMMENT '派单系统预计到达:派单时刻+备车天数+里程/500天。备车合肥或临沂1天其余2天。里程优先计划里程,没有再用导航里程。算不出留空。取消派单清空' AFTER `estimated_arrive_time`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND INDEX_NAME = 'idx_task_type_status'
  ) THEN
    ALTER TABLE `shipping_task` ADD INDEX `idx_task_type_status` (`task_type`, `status`, `deleted`);
  END IF;

  UPDATE `shipping_task` SET `task_type` = 'DELIVERY' WHERE `task_type` IS NULL OR `task_type` = '';
END$$
DELIMITER ;

CALL stp_migrate_20261201_trial_task_type();
DROP PROCEDURE IF EXISTS stp_migrate_20261201_trial_task_type;
