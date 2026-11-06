-- 预测到达、预计剩余、延期时间落库，供任务详情和后续报表使用。
-- 公式与 backend/src/services/taskEstimate.js 一致：
--   预测到达 = 创建时间 + 24 小时 + 里程 / 500 * 24 小时（秒归零）
--   延期分钟 = 实际到达 − 预测到达，仅晚到至少 1 分钟才写入
-- 预计剩余分钟依赖高德导航距离，由后端在出库、轨迹上报和打开详情时写入。

DROP PROCEDURE IF EXISTS stp_migrate_20261105_task_estimate_times;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261105_task_estimate_times()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'predicted_arrive_time'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `predicted_arrive_time` DATETIME DEFAULT NULL COMMENT '预测到达时间,任务创建时按创建时间+24小时+里程/500公里*24小时计算并保存' AFTER `arrive_time`,
      ADD COLUMN `remaining_minutes` INT DEFAULT NULL COMMENT '预计剩余时间(分钟),后端按最近上报点到终点的驾车导航里程、日均500公里折算;已完结为空' AFTER `predicted_arrive_time`,
      ADD COLUMN `delay_minutes` INT DEFAULT NULL COMMENT '延期时间(分钟),实际到达晚于预测到达的分钟数;未延期不记录' AFTER `remaining_minutes`;
  END IF;

  UPDATE `shipping_task`
     SET `predicted_arrive_time` = CAST(DATE_FORMAT(
           DATE_ADD(`create_time`, INTERVAL ((24 + `mileage` / 500 * 24) * 3600) SECOND),
           '%Y-%m-%d %H:%i:00') AS DATETIME)
   WHERE `deleted` = 0
     AND `mileage` IS NOT NULL
     AND `mileage` > 0
     AND `predicted_arrive_time` IS NULL;

  UPDATE `shipping_task`
     SET `delay_minutes` = TIMESTAMPDIFF(MINUTE, `predicted_arrive_time`, `arrive_time`)
   WHERE `deleted` = 0
     AND `predicted_arrive_time` IS NOT NULL
     AND `arrive_time` IS NOT NULL
     AND TIMESTAMPDIFF(MINUTE, `predicted_arrive_time`, `arrive_time`) > 0
     AND `delay_minutes` IS NULL;
END$$
DELIMITER ;

CALL stp_migrate_20261105_task_estimate_times();
DROP PROCEDURE IF EXISTS stp_migrate_20261105_task_estimate_times;
