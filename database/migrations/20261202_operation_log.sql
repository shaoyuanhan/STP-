-- 平台内部操作日志表：记录手工建单、编辑任务、改址、派单/改派、计费规则保存等平台侧操作，
-- 与 outbound_retry_record、inbound_call_log 在系统日志中统一按业务单号串联全链路。

CREATE TABLE IF NOT EXISTS `operation_log` (
  `id` BIGINT NOT NULL AUTO_INCREMENT COMMENT '主键',
  `biz_type` VARCHAR(64) NOT NULL COMMENT '业务类型编码',
  `biz_name` VARCHAR(64) NOT NULL COMMENT '业务操作名称',
  `biz_no` VARCHAR(128) DEFAULT NULL COMMENT '业务单号(任务单号/批次号等)',
  `operator` VARCHAR(64) DEFAULT NULL COMMENT '操作人',
  `request_body` MEDIUMTEXT DEFAULT NULL COMMENT '请求参数/变更摘要JSON',
  `response_body` MEDIUMTEXT DEFAULT NULL COMMENT '返回结果JSON',
  `result_status` VARCHAR(16) NOT NULL DEFAULT 'SUCCESS' COMMENT '操作结果:SUCCESS-成功,FAIL-失败',
  `error_message` VARCHAR(500) DEFAULT NULL COMMENT '失败原因',
  `duration` INT DEFAULT NULL COMMENT '处理耗时,毫秒',
  `source_ip` VARCHAR(64) DEFAULT NULL COMMENT '来源IP',
  `create_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '操作时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  KEY `idx_ol_biz_no` (`biz_no`),
  KEY `idx_ol_biz_type` (`biz_type`),
  KEY `idx_ol_create_at` (`create_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='平台内部操作日志表';
