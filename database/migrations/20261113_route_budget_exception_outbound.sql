USE tms_vehicle;

DROP PROCEDURE IF EXISTS stp_migrate_20261113_route_budget_exception_outbound;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261113_route_budget_exception_outbound()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'shipping_task'
      AND COLUMN_NAME = 'route_mileage'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `route_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT '路线预算里程km,待派单起终点编辑后按最新坐标计算,用于预测到达;不覆盖CRM计划里程' AFTER `mileage`;
  END IF;

  ALTER TABLE `shipping_task`
    MODIFY COLUMN `predicted_arrive_time` DATETIME DEFAULT NULL COMMENT '预测到达时间,任务接收时间+发车准备时长+预测里程/500公里*24小时;编辑后预测里程取最新路线预算里程';

  ALTER TABLE `outbound_retry_record`
    MODIFY COLUMN `biz_type` VARCHAR(32) NOT NULL COMMENT '业务类型:TASK_PUSH_SQ-发运任务推送狮桥,TASK_CANCEL_PUSH_SQ-取消派单推送狮桥,EXCEPTION_REVIEW_PUSH_SQ-异常审批结果推送狮桥,RECEIPT_PUSH_CRM-回单推送CRM,OUTBOUND_PUSH_WMS-出库推送WMS';
END$$
DELIMITER ;

CALL stp_migrate_20261113_route_budget_exception_outbound();
DROP PROCEDURE IF EXISTS stp_migrate_20261113_route_budget_exception_outbound;
