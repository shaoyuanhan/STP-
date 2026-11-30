DROP PROCEDURE IF EXISTS stp_migrate_20261130_task_endpoints_changed;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261130_task_endpoints_changed()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'endpoints_changed'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `endpoints_changed` TINYINT NOT NULL DEFAULT 0 COMMENT '起终点是否在首次同步后改过:0-仍是首次下发,1-提车或交付地址已改,展示改用导航里程' AFTER `route_mileage`;
  END IF;

  UPDATE shipping_task t
     SET t.endpoints_changed = 1
   WHERE t.deleted = 0
     AND t.endpoints_changed = 0
     AND EXISTS (
       SELECT 1 FROM task_status_log l
        WHERE l.task_id = t.id AND l.deleted = 0
          AND l.remark LIKE '同申请 %修改终点%'
     );
END$$
DELIMITER ;

CALL stp_migrate_20261130_task_endpoints_changed();
DROP PROCEDURE IF EXISTS stp_migrate_20261130_task_endpoints_changed;
