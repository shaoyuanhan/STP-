-- 电子签调整：以 VIN 为主键挂电子签号，一签多 VIN（电子签+VIN 一行明细），更换电子签由 CRM 同步。
-- 签署状态改为全量透传 CRM 原文（未签署 / 深向-客户-待客户签署 / 深向-物流-待物流签署 / 深向-物流-完成签署 /
-- 深向-物流-客户-待客户签署 / 深向-物流-客户-待物流签署 / 已完成签署）；STP 叠加态：已更换 / 已取消。
-- 存量旧枚举数据一并转换：WAIT_SIGN→深向-物流-待物流签署、SIGNED→已完成签署、CANCELLED/REVOKED→已取消、REPLACED→已更换。
-- 在已选择目标数据库后执行；可重复执行，不会清空或重建现有业务表。

DROP PROCEDURE IF EXISTS stp_migrate_20261109_esign_multi_vin;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261109_esign_multi_vin()
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'esign_record' AND INDEX_NAME = 'uk_esign_id'
  ) THEN
    ALTER TABLE `esign_record` DROP INDEX `uk_esign_id`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'esign_record' AND INDEX_NAME = 'uk_esign_vin'
  ) THEN
    ALTER TABLE `esign_record` ADD UNIQUE KEY `uk_esign_vin` (`esign_id`, `vin`);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'esign_record' AND INDEX_NAME = 'idx_vin'
  ) THEN
    ALTER TABLE `esign_record` ADD KEY `idx_vin` (`vin`);
  END IF;

  ALTER TABLE `esign_record`
    MODIFY COLUMN `esign_id` VARCHAR(64) NOT NULL COMMENT '电子签ID,CRM同步,同一电子签可覆盖多个VIN,与VIN联合唯一',
    MODIFY COLUMN `vin` VARCHAR(17) DEFAULT NULL COMMENT 'VIN码,业务主键,每台车至多一条待签署(当前)电子签明细,更换电子签由CRM同步',
    MODIFY COLUMN `sign_status` VARCHAR(64) NOT NULL DEFAULT '未签署' COMMENT '签署状态:全量透传CRM原文(未签署/深向-客户-待客户签署/深向-物流-待物流签署/深向-物流-完成签署/深向-物流-客户-待客户签署/深向-物流-客户-待物流签署/已完成签署),STP叠加态:已更换(CRM更换电子签时旧活跃明细)/已取消(任务取消联动)',
    MODIFY COLUMN `sign_time` DATETIME DEFAULT NULL COMMENT '签署完成时间,CRM签署状态同步回填',
    MODIFY COLUMN `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名,CRM/狮桥同步记来源系统';

  -- 存量旧枚举 → CRM 原文 / STP 叠加态（幂等：仅转换仍为旧枚举的行）
  UPDATE `esign_record` SET `sign_status` = '深向-物流-待物流签署' WHERE `sign_status` = 'WAIT_SIGN';
  UPDATE `esign_record` SET `sign_status` = '已完成签署' WHERE `sign_status` = 'SIGNED';
  UPDATE `esign_record` SET `sign_status` = '已取消' WHERE `sign_status` IN ('CANCELLED', 'REVOKED', 'EXPIRED', 'REJECTED');
  UPDATE `esign_record` SET `sign_status` = '已更换' WHERE `sign_status` = 'REPLACED';

  ALTER TABLE `esign_record` COMMENT = '电子签台账表(以VIN为主键挂电子签号,一签多VIN,电子签+VIN一行明细,签署状态全量透传CRM原文)';
END$$
DELIMITER ;

CALL stp_migrate_20261109_esign_multi_vin();
DROP PROCEDURE IF EXISTS stp_migrate_20261109_esign_multi_vin;
