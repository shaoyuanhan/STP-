-- 2026-11-13 发运地点（提车点）按设计表结构对齐
-- 1) 工厂管理下线，factory 表不再使用（确认无用后可手工执行：DROP TABLE IF EXISTS `factory`;）
-- 2) factory_pickup_point 审计字段统一为 create_time / update_time
-- 3) 表结构：工厂名称、提车点名称/仓库、提车省/市/区县、城市编码、详细地址、
--    提车联系人姓名、提车联系人电话、备注、创建人/更新时间、逻辑删除

ALTER TABLE `factory_pickup_point`
  CHANGE COLUMN `create_at` `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  CHANGE COLUMN `update_at` `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间';
