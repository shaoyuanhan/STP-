CREATE TABLE IF NOT EXISTS `transport_exception` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `report_no` VARCHAR(64) NOT NULL COMMENT '异常编号,狮桥全局唯一幂等键',
  `task_id` BIGINT UNSIGNED NOT NULL COMMENT '发运任务ID',
  `exception_type` VARCHAR(64) NOT NULL COMMENT '异常类型',
  `delay_days` DECIMAL(5,1) NOT NULL DEFAULT 0 COMMENT '申报延期天数，0.5 表示半天',
  `reason` VARCHAR(500) NOT NULL COMMENT '异常原因',
  `reporter` VARCHAR(64) DEFAULT NULL COMMENT '上报人',
  `report_time` DATETIME NOT NULL COMMENT '上报时间',
  `attachments` TEXT COMMENT '异常附件JSON数组',
  `status` VARCHAR(16) NOT NULL DEFAULT 'PENDING' COMMENT '审批状态:PENDING-待审批,APPROVED-已通过,REJECTED-已驳回',
  `before_predicted_arrive_time` DATETIME DEFAULT NULL COMMENT '审批前预测到达时间',
  `approved_arrive_time` DATETIME DEFAULT NULL COMMENT '核准后预测到达时间',
  `review_comment` VARCHAR(500) DEFAULT NULL COMMENT '审批意见',
  `reviewer_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '审批人ID',
  `reviewer_name` VARCHAR(64) DEFAULT NULL COMMENT '审批人姓名',
  `review_time` DATETIME DEFAULT NULL COMMENT '审批时间',
  `version` INT NOT NULL DEFAULT 0 COMMENT '乐观锁版本号',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_exception_report_no` (`report_no`),
  KEY `idx_exception_task_id` (`task_id`),
  KEY `idx_exception_status_time` (`status`,`report_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='运输异常上报与审批表';

DROP PROCEDURE IF EXISTS stp_migrate_20261113_route_exception;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261113_route_exception()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'actual_mileage'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `actual_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT '实际里程km,按最终提车地址与到达坐标计算' AFTER `mileage`,
      ADD COLUMN `actual_start_address` VARCHAR(255) DEFAULT NULL COMMENT '实际起点地址' AFTER `actual_mileage`,
      ADD COLUMN `actual_start_longitude` DECIMAL(11,7) DEFAULT NULL COMMENT '实际起点经度' AFTER `actual_start_address`,
      ADD COLUMN `actual_start_latitude` DECIMAL(10,7) DEFAULT NULL COMMENT '实际起点纬度' AFTER `actual_start_longitude`,
      ADD COLUMN `actual_end_address` VARCHAR(255) DEFAULT NULL COMMENT '实际终点地址' AFTER `actual_start_latitude`,
      ADD COLUMN `actual_end_longitude` DECIMAL(11,7) DEFAULT NULL COMMENT '实际终点经度' AFTER `actual_end_address`,
      ADD COLUMN `actual_end_latitude` DECIMAL(10,7) DEFAULT NULL COMMENT '实际终点纬度' AFTER `actual_end_longitude`,
      ADD COLUMN `exception_fee` DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT '异常费用' AFTER `actual_end_latitude`,
      ADD COLUMN `exception_desc` VARCHAR(500) DEFAULT NULL COMMENT '异常费用描述' AFTER `exception_fee`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'freight_bill' AND COLUMN_NAME = 'actual_mileage'
  ) THEN
    ALTER TABLE `freight_bill`
      ADD COLUMN `actual_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT '实际里程km' AFTER `mileage`,
      ADD COLUMN `actual_start_address` VARCHAR(255) DEFAULT NULL COMMENT '实际起点地址快照' AFTER `actual_mileage`,
      ADD COLUMN `actual_end_address` VARCHAR(255) DEFAULT NULL COMMENT '实际终点地址快照' AFTER `actual_start_address`,
      ADD COLUMN `exception_fee` DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT '异常费用' AFTER `actual_freight`,
      ADD COLUMN `exception_desc` VARCHAR(500) DEFAULT NULL COMMENT '异常费用描述' AFTER `exception_fee`;
  END IF;
END$$
DELIMITER ;

CALL stp_migrate_20261113_route_exception();
DROP PROCEDURE IF EXISTS stp_migrate_20261113_route_exception;
