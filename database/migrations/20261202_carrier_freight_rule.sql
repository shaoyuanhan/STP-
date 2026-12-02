-- 承运商里程阶梯运费规则表（按里程区间全额阶梯计价：计划运费 = 里程 × 对应区间单价）
-- 在已选择目标数据库后执行；不会清空或重建现有业务表。

CREATE TABLE IF NOT EXISTS `carrier_freight_rule` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `carrier_id` BIGINT UNSIGNED NOT NULL COMMENT '承运商ID',
  `min_mileage` DECIMAL(10,2) NOT NULL DEFAULT 0.00 COMMENT '起始里程(km)',
  `max_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT '截止里程(km),NULL表示无上限(以上)',
  `unit_price` DECIMAL(10,2) NOT NULL COMMENT '上游单价(元/km)',
  `sort_order` INT NOT NULL DEFAULT 0 COMMENT '排序',
  `status` TINYINT NOT NULL DEFAULT 1 COMMENT '状态:1-启用,0-停用',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  KEY `idx_carrier_id` (`carrier_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='承运商里程阶梯运费规则表';
