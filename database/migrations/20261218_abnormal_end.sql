-- 在途异常结束（TERMINATING 终止确认中 / ABNORMAL_END 异常结束）字段迁移（幂等）
SET NAMES utf8mb4;

DROP PROCEDURE IF EXISTS stp_migrate_20261218_abnormal_end;
DELIMITER $$
CREATE PROCEDURE stp_migrate_20261218_abnormal_end()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'abnormal_end_reason'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `abnormal_end_reason` VARCHAR(500) DEFAULT NULL COMMENT '在途异常结束原因' AFTER `cancel_time`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'abnormal_end_time'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `abnormal_end_time` DATETIME DEFAULT NULL COMMENT '在途异常结束时间' AFTER `abnormal_end_reason`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'abnormal_end_photos'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `abnormal_end_photos` JSON DEFAULT NULL COMMENT '异常结束凭证照片URL列表' AFTER `abnormal_end_time`;
  END IF;
END$$
DELIMITER ;

CALL stp_migrate_20261218_abnormal_end();
DROP PROCEDURE IF EXISTS stp_migrate_20261218_abnormal_end;
