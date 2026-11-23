-- 轨迹上报时保存上一有效点到本点的导航路段，读取轨迹不再临时批量调用高德。
DROP PROCEDURE IF EXISTS stp_migrate_20261123_track_route;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261123_track_route()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transport_track' AND COLUMN_NAME = 'route_path'
  ) THEN
    ALTER TABLE `transport_track`
      ADD COLUMN `route_path` JSON DEFAULT NULL COMMENT '上一有效上报点(首点为发运起点)到本点的导航折线' AFTER `report_time`,
      ADD COLUMN `route_distance` INT UNSIGNED DEFAULT NULL COMMENT '导航路段里程(米)' AFTER `route_path`,
      ADD COLUMN `route_duration` INT UNSIGNED DEFAULT NULL COMMENT '导航路段耗时(秒)' AFTER `route_distance`,
      ADD COLUMN `route_status` VARCHAR(16) DEFAULT NULL COMMENT '路线规划状态:SUCCESS/FAILED/SKIPPED/REJECTED' AFTER `route_duration`,
      ADD COLUMN `route_error` VARCHAR(255) DEFAULT NULL COMMENT '路线规划失败或跳过原因' AFTER `route_status`;
  END IF;
END$$
DELIMITER ;

CALL stp_migrate_20261123_track_route();
DROP PROCEDURE IF EXISTS stp_migrate_20261123_track_route;
