-- =====================================================================
-- STP 智能运输管理平台 · 数据库表结构（MySQL 5.7+ / 8.0 兼容）
-- 依据《STP 智能运输管理平台 后端技术方案》2.4 节 + 《重构统一契约 v2》第 4 节
-- 执行方式: mysql -u root -p < schema.sql
-- 说明:
--   1. 库名 tms_vehicle，共 12 张业务表 + 3 张支撑表 + 1 张单据序列号表 sys_sequences
--   2. 所有业务表统一审计字段: id/create_id/create_name/create_time/
--      update_id/update_name/update_time/deleted(0 未删除/1 已删除)
--   3. 契约增补: shipping_task 新增 delivery_address(交付地址) 与 version(乐观锁)
--   4. 契约第 9 节要求派单备注/CRM 备注 ≤500 字，故 shipping_task.remark、
--      dispatch_record.remark 由技术方案的 VARCHAR(255) 放宽为 VARCHAR(500)
-- =====================================================================
CREATE DATABASE IF NOT EXISTS tms_vehicle DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
USE tms_vehicle;

SET FOREIGN_KEY_CHECKS = 0;

DROP TABLE IF EXISTS esign_record;
DROP TABLE IF EXISTS freight_adjust_log;
DROP TABLE IF EXISTS transport_exception;
DROP TABLE IF EXISTS freight_bill;
DROP TABLE IF EXISTS transport_track;
DROP TABLE IF EXISTS task_status_log;
DROP TABLE IF EXISTS dispatch_record;
DROP TABLE IF EXISTS shipping_task_vehicle;
DROP TABLE IF EXISTS shipping_task;
DROP TABLE IF EXISTS driver;
DROP TABLE IF EXISTS factory;
DROP TABLE IF EXISTS carrier;
DROP TABLE IF EXISTS sys_file_meta;
DROP TABLE IF EXISTS sys_operation_log;
DROP TABLE IF EXISTS sys_area;
DROP TABLE IF EXISTS sys_sequences;

-- ---------------------------------------------------------------------
-- 1. carrier 承运商表
-- ---------------------------------------------------------------------
CREATE TABLE `carrier` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `carrier_code` VARCHAR(32) NOT NULL COMMENT '承运商编码,规则CAR-三位序列号,全局递增',
  `external_carrier_id` VARCHAR(64) DEFAULT NULL COMMENT '第三方承运商ID,外部系统主键,派单/回传可用其定位',
  `carrier_name` VARCHAR(128) NOT NULL COMMENT '承运商名称,唯一,去重校验',
  `contact_person` VARCHAR(64) NOT NULL COMMENT '联系人',
  `contact_phone` VARCHAR(20) NOT NULL COMMENT '联系电话',
  `cooperation_routes` VARCHAR(512) DEFAULT NULL COMMENT '合作路线',
  `remark` VARCHAR(512) DEFAULT NULL COMMENT '备注',
  `status` TINYINT NOT NULL DEFAULT 1 COMMENT '状态:1-合作中,0-已停用,停用后不可被派单,在途不受影响',
  `create_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '创建人ID',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_carrier_code` (`carrier_code`),
  UNIQUE KEY `uk_external_carrier_id` (`external_carrier_id`),
  UNIQUE KEY `uk_carrier_name` (`carrier_name`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='承运商表';

-- ---------------------------------------------------------------------
-- 2. driver 司机表
-- ---------------------------------------------------------------------
CREATE TABLE `driver` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `driver_name` VARCHAR(64) NOT NULL COMMENT '司机姓名,必填,不可修改',
  `external_driver_id` VARCHAR(64) DEFAULT NULL COMMENT '第三方司机ID,外部系统主键,接单/同步可用其定位',
  `phone` VARCHAR(20) NOT NULL COMMENT '手机号,一份档案一个手机号',
  `id_card` VARCHAR(18) NOT NULL COMMENT '身份证号,必填,不可修改。同承运商可因不同手机号有多份档案',
  `carrier_id` BIGINT UNSIGNED NOT NULL COMMENT '所属承运商ID,司机档案按承运商隔离',
  `license_no` VARCHAR(32) DEFAULT NULL COMMENT '驾驶证号',
  `license_type` VARCHAR(8) DEFAULT NULL COMMENT '准驾车型',
  `license_valid_from` DATE NOT NULL COMMENT '驾驶证有效期自',
  `license_valid_to` DATE NOT NULL COMMENT '驾驶证有效期至',
  `source` TINYINT NOT NULL DEFAULT 1 COMMENT '来源:1-自建,2-狮桥同步(按手机号定位档案)',
  `status` TINYINT NOT NULL DEFAULT 1 COMMENT '状态:1-启用,0-停用,停用后不可分派任务,不影响在途运单',
  `remark` VARCHAR(512) DEFAULT NULL COMMENT '备注',
  `create_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '创建人ID',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_carrier_external` (`carrier_id`,`external_driver_id`),
  KEY `idx_carrier_id` (`carrier_id`),
  KEY `idx_phone` (`phone`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='司机表';

-- ---------------------------------------------------------------------
-- 3. (已移除) 承运商-司机关联表
--    司机档案按承运商隔离后，归属由 driver.carrier_id 承载，不再需要多对多关联表
-- ---------------------------------------------------------------------

-- ---------------------------------------------------------------------
-- 4. shipping_task 发运任务主表（head）
--    契约增补: delivery_address 交付地址（PRD 要求）；version 乐观锁版本号
-- ---------------------------------------------------------------------
CREATE TABLE `shipping_task` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `task_no` VARCHAR(32) NOT NULL COMMENT '任务单号,规则FY+yyyyMMdd+4位序列,唯一',
  `task_source` VARCHAR(16) NOT NULL DEFAULT 'CRM' COMMENT '任务来源:CRM-CRM下发,MANUAL-手工创建,VDM-VDM下发',
  `task_type` VARCHAR(16) NOT NULL DEFAULT 'DELIVERY' COMMENT '业务类型:DELIVERY-整车交付,TRIAL-试用车,VALIDATION-验证车。与任务来源 task_source 正交',
  `apply_no` VARCHAR(64) DEFAULT NULL COMMENT '发运申请号(CRM/VDM),一个申请可包含多个订单;手工单可空',
  `apply_time` DATETIME DEFAULT NULL COMMENT 'VDM申请时间',
  `applicant_name` VARCHAR(64) DEFAULT NULL COMMENT '申请人(VDM)',
  `applicant_id` VARCHAR(64) DEFAULT NULL COMMENT '申请人ID(VDM)',
  `order_no` VARCHAR(64) DEFAULT NULL COMMENT '订单号,CRM单全局唯一;手工单可空,空值存NULL,唯一索引允许多个NULL',
  `transport_no` VARCHAR(64) DEFAULT NULL COMMENT '承运商接单返回的第三方承运单号',
  `carrier_plate_no` VARCHAR(24) DEFAULT NULL COMMENT '承运托运车牌号(物流托运时狮桥回传)',
  `customer_name` VARCHAR(128) NOT NULL COMMENT '客户名称',
  `region` VARCHAR(64) DEFAULT NULL COMMENT '大区',
  `sales_person` VARCHAR(64) DEFAULT NULL COMMENT '销售人员姓名',
  `sales_phone` VARCHAR(20) DEFAULT NULL COMMENT '销售人员联系方式',
  `delivery_area` VARCHAR(128) DEFAULT NULL COMMENT '交付地区',
  `delivery_address` VARCHAR(255) DEFAULT NULL COMMENT '交付地址,契约增补(PRD要求),CRM下发必填',
  `receiver_name` VARCHAR(64) DEFAULT NULL COMMENT '接车联系人',
  `receiver_phone` VARCHAR(20) DEFAULT NULL COMMENT '接车人联系电话',
  `factory` VARCHAR(128) DEFAULT NULL COMMENT '生产工厂',
  `storage_location` VARCHAR(128) DEFAULT NULL COMMENT '存放地点',
  `ship_method` VARCHAR(16) NOT NULL DEFAULT '送车' COMMENT '发运方式:送车/人工驾送/物流托运',
  `transport_mode` TINYINT DEFAULT NULL COMMENT '运送方式:1-人工驾送,2-物流托运',
  `pickup_area` VARCHAR(128) DEFAULT NULL COMMENT '提车地区,格式:省|市|区,CRM发运申请下发',
  `pickup_address` VARCHAR(255) DEFAULT NULL COMMENT '提车详细地址,CRM发运申请下发',
  `pickup_contact` VARCHAR(64) DEFAULT NULL COMMENT '提车联系人,CRM发运申请下发',
  `pickup_phone` VARCHAR(20) DEFAULT NULL COMMENT '提车联系电话,CRM发运申请下发',
  `ship_location` VARCHAR(128) DEFAULT NULL COMMENT '发运地点,取自CRM发运申请',
  `start_longitude` DECIMAL(10,6) DEFAULT NULL COMMENT '发运起点经度',
  `start_latitude` DECIMAL(10,6) DEFAULT NULL COMMENT '发运起点纬度',
  `end_longitude` DECIMAL(10,6) DEFAULT NULL COMMENT '交付终点经度',
  `end_latitude` DECIMAL(10,6) DEFAULT NULL COMMENT '交付终点纬度',
  `customer_expected_pickup_time` DATETIME DEFAULT NULL COMMENT '客户预计提车时间,CRM发运申请下发',
  `plan_pickup_date` DATE DEFAULT NULL COMMENT '计划提车日期,承运商接单返回',
  `estimated_arrive_time` DATETIME DEFAULT NULL COMMENT '承运商接单返回的司机预计到达时间,选填',
  `system_estimated_arrive_time` DATETIME DEFAULT NULL COMMENT '派单系统预计到达:派单时刻+备车天数+里程/500天。备车合肥或临沂1天其余2天。里程优先计划里程,没有再用导航里程。算不出留空。取消派单清空',
  `outbound_date` DATETIME DEFAULT NULL COMMENT '出库日期,WMS出库回传',
  `ship_time` DATETIME DEFAULT NULL COMMENT '发运时间,司机提车发运时间',
  `pickup_photos` JSON DEFAULT NULL COMMENT '当前生效提车照片URL列表',
  `arrive_time` DATETIME DEFAULT NULL COMMENT '到达时间,司机操作到达',
  `arrive_photos` JSON DEFAULT NULL COMMENT '当前生效到达照片URL列表',
  `predicted_arrive_time` DATETIME DEFAULT NULL COMMENT '预测到达时间,任务接收时间+发车准备时长+预测里程/500公里*24小时;编辑后预测里程取最新路线预算里程',
  `remaining_minutes` INT DEFAULT NULL COMMENT '预计剩余时间(分钟),后端按最近上报点到终点的驾车导航里程、日均500公里折算;已完结为空',
  `delay_minutes` INT DEFAULT NULL COMMENT '延期时间(分钟),实际到达晚于预测到达的分钟数;未延期不记录',
  `finish_time` DATETIME DEFAULT NULL COMMENT '完结时间,司机点击完结',
  `carrier_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '承运商ID,派单后回填',
  `driver_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '司机ID,承运商分配后回填',
  `plan_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '计划运费,线路参考价,CRM同步不可修改,一车一单即单车计划运费',
  `crm_plan_freight` DECIMAL(12,2) DEFAULT NULL COMMENT 'CRM计划运费,CRM发运申请下发的原始值,不随起终点编辑与派单重算覆盖',
  `mileage` DECIMAL(10,2) DEFAULT NULL COMMENT 'CRM计划里程km,CRM发运申请下发,结算运费单继承',
  `route_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT '路线预算里程km,初始取CRM计划里程,待派单起终点编辑后按最新坐标重算并用于预测到达;不覆盖CRM计划里程',
  `endpoints_changed` TINYINT NOT NULL DEFAULT 0 COMMENT '起终点是否在首次同步后改过:0-仍是首次下发,1-提车或交付地址已改,展示改用导航里程',
  `actual_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT '实测里程km,按最终提车地址与到达坐标计算',
  `carrier_reported_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT '承运商申报里程(km)',
  `actual_start_address` VARCHAR(255) DEFAULT NULL COMMENT '实际起点地址,取最后一次保存的提车地址',
  `actual_start_longitude` DECIMAL(11,7) DEFAULT NULL COMMENT '实际起点经度',
  `actual_start_latitude` DECIMAL(10,7) DEFAULT NULL COMMENT '实际起点纬度',
  `actual_end_address` VARCHAR(255) DEFAULT NULL COMMENT '实际终点地址,取狮桥到达位置描述',
  `actual_end_longitude` DECIMAL(11,7) DEFAULT NULL COMMENT '实际终点经度,狮桥到达上报',
  `actual_end_latitude` DECIMAL(10,7) DEFAULT NULL COMMENT '实际终点纬度,狮桥到达上报',
  `exception_fee` DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT '异常费用,独立于实际运费',
  `exception_desc` VARCHAR(500) DEFAULT NULL COMMENT '异常费用描述',
  `actual_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '结算实际运费,仅确认对账时回写,不包含异常费用',
  `carrier_reported_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '承运商到达回传运费(元)',
  `actual_calc_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '实际计算运费(元,到达后按实际里程×计费标准计算)',
  `status` VARCHAR(16) NOT NULL DEFAULT 'WAIT_DISPATCH' COMMENT '状态:WAIT_DISPATCH-待派单,DISPATCHED-已派单,CARRIER_ACCEPTED-承运商已接单,PICKED-已提车,OUTBOUND-已出库,IN_TRANSIT-在途,ARRIVED-已到达,FINISHED-已完结,CANCELLED-已取消',
  `wms_stock_status` VARCHAR(16) DEFAULT NULL COMMENT '建单时WMS库存:IN_STOCK-在库,NO_STOCK-无库存',
  `wms_stock_checked_at` DATETIME DEFAULT NULL COMMENT '建单时WMS库存查询时间',
  `need_esign` TINYINT NOT NULL DEFAULT 1 COMMENT '是否需要电子签:1-提车后通知CRM创建,0-无库存免创建',
  `cancel_reason` VARCHAR(255) DEFAULT NULL COMMENT '取消原因',
  `cancel_time` DATETIME DEFAULT NULL COMMENT '取消时间',
  `abnormal_end_reason` VARCHAR(500) DEFAULT NULL COMMENT '在途异常结束原因',
  `abnormal_end_time` DATETIME DEFAULT NULL COMMENT '在途异常结束时间',
  `abnormal_end_photos` JSON DEFAULT NULL COMMENT '异常结束凭证照片URL列表',
  `remark` VARCHAR(500) DEFAULT NULL COMMENT '备注,CRM同步,≤500字',
  `version` INT NOT NULL DEFAULT 0 COMMENT '乐观锁版本号,每次更新+1,契约增补',
  `create_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '创建人ID',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名,外部系统触发记来源系统',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名,外部系统触发记来源系统',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_task_no` (`task_no`),
  UNIQUE KEY `uk_order_no` (`order_no`),
  KEY `idx_apply_order` (`apply_no`,`order_no`),
  KEY `idx_status_created` (`status`,`create_time`),
  KEY `idx_carrier_id` (`carrier_id`),
  KEY `idx_create_time` (`create_time`),
  KEY `idx_task_source` (`task_source`, `status`),
  KEY `idx_task_type_status` (`task_type`, `status`, `deleted`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发运任务主表';

-- ---------------------------------------------------------------------
-- 5. shipping_task_vehicle 发运任务车辆明细表（一车一单：每个任务仅 1 台车）
-- ---------------------------------------------------------------------
CREATE TABLE `shipping_task_vehicle` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `task_id` BIGINT UNSIGNED NOT NULL COMMENT '发运任务ID',
  `task_no` VARCHAR(32) NOT NULL COMMENT '任务单号,冗余,便于直查',
  `vin` VARCHAR(17) NOT NULL COMMENT 'VIN码',
  `internal_no` VARCHAR(64) DEFAULT NULL COMMENT '内部编号(VDM)',
  `vehicle_form` VARCHAR(64) DEFAULT NULL COMMENT '车辆形态(VDM)',
  `current_warehouse` VARCHAR(128) DEFAULT NULL COMMENT '当前仓库(VDM)',
  `vehicle_owner` VARCHAR(64) DEFAULT NULL COMMENT '当前车辆负责人(VDM)',
  `vehicle_status` VARCHAR(64) DEFAULT NULL COMMENT '当前车辆状态(VDM)',
  `order_no` VARCHAR(64) DEFAULT NULL COMMENT '订单号',
  `report_no` VARCHAR(64) DEFAULT NULL COMMENT '报单号',
  `plan_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '计划运费,单台',
  `actual_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '结算实际运费,仅确认对账时回写',
  `ship_location` VARCHAR(128) DEFAULT NULL COMMENT '发运地点',
  `vehicle_model` VARCHAR(64) DEFAULT NULL COMMENT '车型',
  `engine_config` VARCHAR(64) DEFAULT NULL COMMENT '发动机配置',
  `cabin_type` VARCHAR(32) DEFAULT NULL COMMENT '驾驶室类型',
  `create_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '创建人ID',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  KEY `idx_task_id` (`task_id`),
  KEY `idx_task_no` (`task_no`),
  KEY `idx_vin` (`vin`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发运任务车辆明细表';

-- ---------------------------------------------------------------------
-- 6. dispatch_record 派单/改派/取消派单记录表
-- ---------------------------------------------------------------------
CREATE TABLE `dispatch_record` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `task_id` BIGINT UNSIGNED NOT NULL COMMENT '发运任务ID',
  `task_no` VARCHAR(32) NOT NULL COMMENT '任务单号,冗余',
  `action` VARCHAR(16) NOT NULL COMMENT '动作:DISPATCH-派单,REASSIGN-改派,CANCEL_DISPATCH-取消派单',
  `carrier_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '承运商ID,本次派入/改入的承运商',
  `driver_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '司机ID,如已分配',
  `batch_no` VARCHAR(32) DEFAULT NULL COMMENT '批量派单批次号,单笔派单为空',
  `dispatch_person` VARCHAR(64) NOT NULL COMMENT '派单人',
  `dispatch_time` DATETIME NOT NULL COMMENT '操作日期',
  `cancel_reason` VARCHAR(32) DEFAULT NULL COMMENT '取消原因:承运商无法履约/调度调整/其他',
  `remark` VARCHAR(500) DEFAULT NULL COMMENT '备注,派单备注≤500字',
  `create_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '创建人ID',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  KEY `idx_task_id` (`task_id`),
  KEY `idx_task_no` (`task_no`),
  KEY `idx_batch_no` (`batch_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='派单/改派/取消派单记录表';

-- ---------------------------------------------------------------------
-- 7. task_status_log 任务状态流转日志表（from_status 初始为 NULL）
-- ---------------------------------------------------------------------
CREATE TABLE `task_status_log` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `task_id` BIGINT UNSIGNED NOT NULL COMMENT '发运任务ID',
  `task_no` VARCHAR(32) NOT NULL COMMENT '任务单号,冗余',
  `from_status` VARCHAR(16) DEFAULT NULL COMMENT '原状态,初始为NULL',
  `to_status` VARCHAR(16) NOT NULL COMMENT '目标状态,枚举同shipping_task.status',
  `source` VARCHAR(16) NOT NULL COMMENT '来源:STP/CRM/SQ(狮桥)/CARRIER(承运商通用回传)/WMS',
  `operator` VARCHAR(64) DEFAULT NULL COMMENT '操作人,系统触发记系统名',
  `remark` VARCHAR(255) DEFAULT NULL COMMENT '备注,如提车照片URL等',
  `photos` TEXT DEFAULT NULL COMMENT '提车照片URL JSON数组',
  `create_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '创建人ID',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名,系统触发记来源系统',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '操作时间',
  `update_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  KEY `idx_task_id` (`task_id`),
  KEY `idx_task_no_created` (`task_no`,`create_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='任务状态流转日志表';

-- ---------------------------------------------------------------------
-- 8. transport_track 在途轨迹表
-- ---------------------------------------------------------------------
CREATE TABLE `transport_track` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `task_id` BIGINT UNSIGNED NOT NULL COMMENT '发运任务ID',
  `task_no` VARCHAR(32) NOT NULL COMMENT '任务单号',
  `transport_no` VARCHAR(64) DEFAULT NULL COMMENT '狮桥运输单号,规则SQ+yyyyMMdd+任务id补零4位',
  `longitude` DECIMAL(10,6) NOT NULL COMMENT '经度',
  `latitude` DECIMAL(10,6) NOT NULL COMMENT '纬度',
  `location_desc` VARCHAR(255) DEFAULT NULL COMMENT '当前位置描述',
  `speed` DECIMAL(6,2) DEFAULT NULL COMMENT '当前时速km/h,狮桥无法提供则为空',
  `report_time` DATETIME NOT NULL COMMENT '上报时间,默认1小时一次,可配置',
  `route_path` JSON DEFAULT NULL COMMENT '上一有效上报点(首点为发运起点)到本点的导航折线',
  `route_distance` INT UNSIGNED DEFAULT NULL COMMENT '导航路段里程(米)',
  `route_duration` INT UNSIGNED DEFAULT NULL COMMENT '导航路段耗时(秒)',
  `route_status` VARCHAR(16) DEFAULT NULL COMMENT '路线规划状态:SUCCESS/FAILED/SKIPPED/REJECTED',
  `route_error` VARCHAR(255) DEFAULT NULL COMMENT '路线规划失败或跳过原因',
  `create_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '创建人ID,定时任务记JOB',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名,定时任务记JOB',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  KEY `idx_task_no_report_time` (`task_no`,`report_time`),
  KEY `idx_report_time` (`report_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='在途轨迹表';

-- ---------------------------------------------------------------------
-- 9. freight_bill 运费结算单表（到达时生成，待对账）
-- ---------------------------------------------------------------------
CREATE TABLE `freight_bill` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `freight_no` VARCHAR(32) NOT NULL COMMENT '运费单号,规则YF+yyyyMMdd+4位序列,唯一',
  `task_id` BIGINT UNSIGNED NOT NULL COMMENT '发运任务ID',
  `task_no` VARCHAR(32) NOT NULL COMMENT '任务单号',
  `carrier_id` BIGINT UNSIGNED NOT NULL COMMENT '承运商ID',
  `driver_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '司机ID',
  `start_location` VARCHAR(255) DEFAULT NULL COMMENT '起始详细地址',
  `end_location` VARCHAR(255) DEFAULT NULL COMMENT '讫地详细地址',
  `mileage` DECIMAL(10,2) DEFAULT NULL COMMENT '上游计划里程km',
  `stp_plan_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT 'STP测算里程km',
  `actual_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT '实际里程km',
  `carrier_reported_mileage` DECIMAL(10,2) DEFAULT NULL COMMENT '承运商申报里程(km)',
  `actual_start_address` VARCHAR(255) DEFAULT NULL COMMENT '实际起点地址快照',
  `actual_end_address` VARCHAR(255) DEFAULT NULL COMMENT '实际终点地址快照',
  `upstream_plan_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '上游预计运费(元)',
  `stp_plan_freight` DECIMAL(12,2) DEFAULT NULL COMMENT 'STP计算运费(元)',
  `plan_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '计划运费(兼容字段)',
  `carrier_reported_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '承运商到达回传运费(元)',
  `actual_calc_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '实际计算运费(元)',
  `pending_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '对账前待核运费(元),确认对账时写入结算实际运费',
  `actual_freight` DECIMAL(12,2) DEFAULT NULL COMMENT '结算实际运费(元),仅确认对账时写入,不包含异常费用',
  `exception_fee` DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT '异常费用,独立对账字段',
  `exception_desc` VARCHAR(500) DEFAULT NULL COMMENT '异常费用描述',
  `finish_time` DATETIME DEFAULT NULL COMMENT '完结时间',
  `reconcile_status` TINYINT NOT NULL DEFAULT 0 COMMENT '对账状态:0-待对账,1-已对账',
  `reconcile_time` DATETIME DEFAULT NULL COMMENT '对账时间',
  `reconciler` VARCHAR(64) DEFAULT NULL COMMENT '对账人',
  `create_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '创建人ID',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_freight_no` (`freight_no`),
  KEY `idx_task_no` (`task_no`),
  KEY `idx_carrier_id` (`carrier_id`),
  KEY `idx_reconcile_status` (`reconcile_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='运费结算单表';

CREATE TABLE `transport_exception` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `report_no` VARCHAR(64) NOT NULL COMMENT '异常编号,全局唯一;按YC+年月日+6位每日流水生成',
  `request_no` VARCHAR(64) DEFAULT NULL COMMENT '外部系统/司机端请求编号,重复提交幂等键',
  `task_id` BIGINT UNSIGNED NOT NULL COMMENT '发运任务ID',
  `exception_type` VARCHAR(64) NOT NULL COMMENT '异常类型:发运前异常/在途异常/签收异常',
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
  UNIQUE KEY `uk_exception_request_no` (`request_no`),
  KEY `idx_exception_task_id` (`task_id`),
  KEY `idx_exception_status_time` (`status`,`report_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='运输异常上报与审批表';

-- ---------------------------------------------------------------------
-- 10. freight_adjust_log 运费调整记录表（每次修改运费一条）
-- ---------------------------------------------------------------------
CREATE TABLE `freight_adjust_log` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `freight_bill_id` BIGINT UNSIGNED NOT NULL COMMENT '运费结算单ID',
  `freight_no` VARCHAR(32) NOT NULL COMMENT '运费单号,冗余',
  `before_freight` DECIMAL(12,2) NOT NULL COMMENT '调整前运费',
  `after_freight` DECIMAL(12,2) NOT NULL COMMENT '调整后运费',
  `adjust_reason` VARCHAR(255) DEFAULT NULL COMMENT '调整原因',
  `operator` VARCHAR(64) NOT NULL COMMENT '操作人',
  `create_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '创建人ID',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '操作时间',
  `update_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  KEY `idx_freight_bill_id` (`freight_bill_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='运费调整记录表';

-- ---------------------------------------------------------------------
-- 11. esign_record 电子签台账表（以 VIN 为主键挂电子签号；一签多 VIN：电子签+VIN 为一行明细）
-- ---------------------------------------------------------------------
CREATE TABLE `esign_record` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `esign_id` VARCHAR(64) NOT NULL COMMENT '电子签ID,CRM同步,同一电子签可覆盖多个VIN,与VIN联合唯一',
  `task_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '发运任务ID,VIN+申请单号匹配',
  `task_no` VARCHAR(32) DEFAULT NULL COMMENT '任务单号',
  `vin` VARCHAR(17) DEFAULT NULL COMMENT 'VIN码,业务主键,每台车至多一条待签署(当前)电子签明细,更换电子签由CRM同步',
  `apply_no` VARCHAR(64) DEFAULT NULL COMMENT '发运申请单号',
  `sign_type` VARCHAR(32) DEFAULT NULL COMMENT '签署类型,如物流电子签',
  `trigger_node` VARCHAR(64) DEFAULT NULL COMMENT '触发节点,如CRM完成发运申请',
  `sign_party` VARCHAR(128) DEFAULT NULL COMMENT '签署方',
  `party_consignor` VARCHAR(128) DEFAULT NULL COMMENT '委托方名称,CRM电子签下发,与运单委托方同名',
  `party_carrier` VARCHAR(128) DEFAULT NULL COMMENT '承运商名称,CRM电子签下发,与运单承运商同名',
  `party_customer` VARCHAR(128) DEFAULT NULL COMMENT '客户名称,仅客户交接单由CRM下发,与运单客户同名',
  `initiate_time` DATETIME DEFAULT NULL COMMENT '发起时间,取接收日期',
  `sign_status` VARCHAR(64) NOT NULL DEFAULT '未签署' COMMENT '签署状态:全量透传CRM原文(未签署/深向-客户-待客户签署/深向-物流-待物流签署/深向-物流-完成签署/深向-物流-客户-待客户签署/深向-物流-客户-待物流签署/已完成签署),STP叠加态:已更换(CRM更换电子签时旧活跃明细)/已取消(任务取消联动)',
  `sign_time` DATETIME DEFAULT NULL COMMENT '最近一步的签署完成时间,与分步时间同步',
  `logistics_sign_time` DATETIME DEFAULT NULL COMMENT '物流签署完成时间,物流步骤完成时写入,后续步骤不覆盖',
  `customer_sign_time` DATETIME DEFAULT NULL COMMENT '客户签署完成时间,客户步骤完成时写入;物流交接单为空',
  `receipt_time` DATETIME DEFAULT NULL COMMENT '签收回执确认时间',
  `create_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '创建人ID',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名,CRM同步记CRM系统',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名,CRM/狮桥同步记来源系统',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_esign_vin` (`esign_id`, `vin`),
  KEY `idx_vin` (`vin`),
  KEY `idx_task_no` (`task_no`),
  KEY `idx_sign_status` (`sign_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='电子签台账表(以VIN为主键挂电子签号,一签多VIN,电子签+VIN一行明细)';

-- 一台车当前只保留一条签署状态。每次状态更新追加一条流转，详情按 VIN 回看。
CREATE TABLE `esign_flow` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `vin` VARCHAR(17) NOT NULL COMMENT 'VIN，流转按车回看',
  `esign_id` VARCHAR(64) NOT NULL COMMENT '当时的电子签 ID',
  `esign_record_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '对应台账明细',
  `sign_status` VARCHAR(64) NOT NULL COMMENT '该次更新后的签署状态',
  `event_time` DATETIME NOT NULL COMMENT '该次状态变更的 CRM 同步时间',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '写入时间',
  PRIMARY KEY (`id`),
  KEY `idx_esign_flow_vin` (`vin`, `event_time`, `id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='电子签流转记录';

-- ---------------------------------------------------------------------
-- 12. sys_file_meta 文件元数据表
-- ---------------------------------------------------------------------
CREATE TABLE `sys_file_meta` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `file_name` VARCHAR(255) NOT NULL COMMENT '原始文件名',
  `custom_path` VARCHAR(384) DEFAULT NULL COMMENT '自定义存储目录',
  `etag` VARCHAR(64) DEFAULT NULL COMMENT '文件ETag',
  `url` VARCHAR(1024) NOT NULL COMMENT '文件访问URL',
  `object_key` VARCHAR(512) NOT NULL COMMENT '文件对象键',
  `size` BIGINT UNSIGNED NOT NULL COMMENT '文件大小，字节',
  `md5` VARCHAR(32) DEFAULT NULL COMMENT '文件MD5',
  `content_type` VARCHAR(255) DEFAULT NULL COMMENT '文件MIME类型',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除：0-未删除，1-已删除',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_object_key` (`object_key`),
  KEY `idx_file_create_time` (`create_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='文件元数据表';

-- ---------------------------------------------------------------------
-- 13. sys_operation_log 操作日志表
-- ---------------------------------------------------------------------
CREATE TABLE `sys_operation_log` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `trace_id` VARCHAR(64) DEFAULT NULL COMMENT '链路追踪ID',
  `operation_type` VARCHAR(64) DEFAULT NULL COMMENT '操作类型：INSERT/UPDATE/DELETE/QUERY/OTHER',
  `business_type` VARCHAR(64) DEFAULT NULL COMMENT '业务类型',
  `business_id` VARCHAR(64) DEFAULT NULL COMMENT '业务数据主键ID',
  `operation_desc` VARCHAR(1000) DEFAULT NULL COMMENT '操作描述',
  `source_system` VARCHAR(32) DEFAULT NULL COMMENT '来源系统：STP/CRM/SHIQIAO/WMS/CARRIER_PORTAL/DRIVER_APP/EXTERNAL',
  `target_system` VARCHAR(32) DEFAULT NULL COMMENT '接收系统，当前入站请求为 STP',
  `api_name` VARCHAR(128) DEFAULT NULL COMMENT '接口中文名称',
  `operator_id` BIGINT DEFAULT NULL COMMENT '操作人ID',
  `operator_name` VARCHAR(128) DEFAULT NULL COMMENT '操作人姓名',
  `operator_ip` VARCHAR(64) DEFAULT NULL COMMENT '操作人IP',
  `operator_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '操作时间',
  `before_data` LONGTEXT DEFAULT NULL COMMENT '操作前数据快照',
  `after_data` LONGTEXT DEFAULT NULL COMMENT '操作后数据快照',
  `changed_fields` LONGTEXT DEFAULT NULL COMMENT '变更字段',
  `request_url` VARCHAR(1024) DEFAULT NULL COMMENT '请求URL',
  `request_method` VARCHAR(16) DEFAULT NULL COMMENT '请求方法',
  `request_params` LONGTEXT DEFAULT NULL COMMENT '请求参数',
  `result_status` VARCHAR(32) DEFAULT 'SUCCESS' COMMENT '操作结果：SUCCESS/FAIL',
  `error_message` TEXT DEFAULT NULL COMMENT '错误信息',
  `duration` BIGINT DEFAULT NULL COMMENT '执行耗时，毫秒',
  `extra` LONGTEXT DEFAULT NULL COMMENT '扩展数据',
  `remark` VARCHAR(512) DEFAULT NULL COMMENT '备注',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除：0-未删除，1-已删除',
  PRIMARY KEY (`id`),
  KEY `idx_operation_trace` (`trace_id`),
  KEY `idx_operation_business` (`business_type`,`business_id`),
  KEY `idx_operation_operator` (`operator_id`),
  KEY `idx_operation_time` (`operator_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='操作日志表';

-- ---------------------------------------------------------------------
-- 14. sys_area 城市地区字典表
-- ---------------------------------------------------------------------
CREATE TABLE `sys_area` (
  `id` VARCHAR(32) NOT NULL COMMENT '地区ID',
  `pid` VARCHAR(32) DEFAULT '0' COMMENT '父级地区ID',
  `type` VARCHAR(16) NOT NULL DEFAULT 'CITY' COMMENT '地区类型',
  `name` VARCHAR(64) NOT NULL COMMENT '地区名称',
  `region` VARCHAR(64) DEFAULT NULL COMMENT '所属大区',
  `longitude` DECIMAL(10,6) DEFAULT NULL COMMENT '经度',
  `latitude` DECIMAL(10,6) DEFAULT NULL COMMENT '纬度',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除：0-未删除，1-已删除',
  PRIMARY KEY (`id`),
  KEY `idx_area_parent` (`pid`,`type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='城市地区字典表';

INSERT INTO `sys_area` (`id`, `pid`, `type`, `name`) VALUES
('CITY0001','0','CITY','北京'),('CITY0002','0','CITY','天津'),('CITY0003','0','CITY','上海'),('CITY0004','0','CITY','重庆'),
('CITY0005','0','CITY','合肥'),('CITY0006','0','CITY','六安'),('CITY0007','0','CITY','巢湖'),('CITY0008','0','CITY','淮南'),
('CITY0009','0','CITY','蚌埠'),('CITY0010','0','CITY','宿州'),('CITY0011','0','CITY','芜湖'),('CITY0012','0','CITY','马鞍山'),
('CITY0013','0','CITY','安庆'),('CITY0014','0','CITY','阜阳'),('CITY0015','0','CITY','滁州'),('CITY0016','0','CITY','淮北'),
('CITY0017','0','CITY','铜陵'),('CITY0018','0','CITY','宣城'),('CITY0019','0','CITY','池州'),('CITY0020','0','CITY','黄山'),
('CITY0021','0','CITY','亳州'),('CITY0022','0','CITY','南京'),('CITY0023','0','CITY','常州'),('CITY0024','0','CITY','苏州'),
('CITY0025','0','CITY','徐州'),('CITY0026','0','CITY','无锡'),('CITY0027','0','CITY','南通'),('CITY0028','0','CITY','镇江'),
('CITY0029','0','CITY','扬州'),('CITY0030','0','CITY','泰州'),('CITY0031','0','CITY','盐城'),('CITY0032','0','CITY','连云港'),
('CITY0033','0','CITY','淮安'),('CITY0034','0','CITY','宿迁'),('CITY0035','0','CITY','杭州'),('CITY0036','0','CITY','宁波'),
('CITY0037','0','CITY','温州'),('CITY0038','0','CITY','嘉兴'),('CITY0039','0','CITY','绍兴'),('CITY0040','0','CITY','金华'),
('CITY0041','0','CITY','台州'),('CITY0042','0','CITY','郑州'),('CITY0043','0','CITY','洛阳'),('CITY0044','0','CITY','开封'),
('CITY0045','0','CITY','长沙'),('CITY0046','0','CITY','株洲'),('CITY0047','0','CITY','武汉'),('CITY0048','0','CITY','宜昌'),
('CITY0049','0','CITY','襄阳'),('CITY0050','0','CITY','济南'),('CITY0051','0','CITY','青岛'),('CITY0052','0','CITY','烟台'),
('CITY0053','0','CITY','临沂'),('CITY0054','0','CITY','济宁'),('CITY0055','0','CITY','淄博'),('CITY0056','0','CITY','太原'),
('CITY0057','0','CITY','石家庄'),('CITY0058','0','CITY','唐山'),('CITY0059','0','CITY','保定'),('CITY0060','0','CITY','南昌'),
('CITY0061','0','CITY','九江'),('CITY0062','0','CITY','广州'),('CITY0063','0','CITY','深圳'),('CITY0064','0','CITY','东莞'),
('CITY0065','0','CITY','佛山'),('CITY0066','0','CITY','成都'),('CITY0067','0','CITY','西安'),('CITY0068','0','CITY','福州'),
('CITY0069','0','CITY','厦门'),('CITY0070','0','CITY','昆明'),('CITY0071','0','CITY','贵阳'),('CITY0072','0','CITY','南宁'),
('CITY0073','0','CITY','兰州'),('CITY0074','0','CITY','西宁'),('CITY0075','0','CITY','银川'),('CITY0076','0','CITY','拉萨'),
('CITY0077','0','CITY','海口'),('CITY0078','0','CITY','三亚'),('CITY0079','0','CITY','哈尔滨'),('CITY0080','0','CITY','长春'),
('CITY0081','0','CITY','沈阳'),('CITY0082','0','CITY','大连'),('CITY0083','0','CITY','呼和浩特'),('CITY0084','0','CITY','包头'),
('CITY0085','0','CITY','乌鲁木齐'),('CITY0086','0','CITY','吐鲁番'),('CITY0087','0','CITY','喀什'),('CITY0088','0','CITY','台北'),
('CITY0089','0','CITY','香港'),('CITY0090','0','CITY','澳门')
ON DUPLICATE KEY UPDATE `name` = VALUES(`name`), `deleted` = 0;


-- ---------------------------------------------------------------------
-- 15. factory_pickup_point 发运地点（提车点）表
--     提车点名称与 CRM 发运地点匹配，城市编码用于狮桥 startCityCode
-- ---------------------------------------------------------------------
CREATE TABLE `factory_pickup_point` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `factory` VARCHAR(64) NOT NULL COMMENT '工厂名称',
  `point_name` VARCHAR(128) NOT NULL COMMENT '提车点名称/仓库，与 CRM 发运地点匹配',
  `province` VARCHAR(32) NOT NULL COMMENT '提车省份',
  `city` VARCHAR(32) NOT NULL COMMENT '提车城市',
  `district` VARCHAR(32) NOT NULL COMMENT '提车区/县',
  `city_code` VARCHAR(16) NOT NULL COMMENT '城市编码',
  `address` VARCHAR(255) NOT NULL COMMENT '详细地址',
  `contact_name` VARCHAR(64) NOT NULL COMMENT '提车联系人姓名',
  `contact_phone` VARCHAR(20) NOT NULL COMMENT '提车联系人电话，E.164',
  `remark` VARCHAR(255) DEFAULT NULL COMMENT '备注',
  `create_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '创建人ID',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除：0-未删除，1-已删除',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_pickup_point_name` (`point_name`),
  KEY `idx_pickup_point_region` (`province`, `city`, `district`),
  KEY `idx_pickup_point_create_time` (`create_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发运地点（提车点）表';

-- ---------------------------------------------------------------------
-- 16. sys_sequences 单据序列号表
--     CAR   -> CAR-001            承运商编码,全局递增
--     FY    -> FY202610190001     任务单号,按日重置
--     YF    -> YF202610190001     运费单号,按日重置
--     PD    -> PD202610190001     批量派单批次号,按日重置
--     YC    -> YC202611130001     异常编号,按日重置
-- ---------------------------------------------------------------------
CREATE TABLE `sys_sequences` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `seq_key` VARCHAR(64) NOT NULL COMMENT '序列键:CAR全局;FY/YF/PD/YC为 前缀:yyyyMMdd 按日重置',
  `seq_val` BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '当前序列值',
  `create_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '创建人ID',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_id` BIGINT UNSIGNED DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名',
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_seq_key` (`seq_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='单据序列号表';

-- ---------------------------------------------------------------------
-- 17. outbound_retry_record 外呼调用记录表
-- ---------------------------------------------------------------------
CREATE TABLE `outbound_retry_record` (
  `id` BIGINT NOT NULL AUTO_INCREMENT COMMENT '主键',
  `biz_type` VARCHAR(32) NOT NULL COMMENT '业务类型:TASK_PUSH_SQ-发运任务推送狮桥,TASK_CANCEL_PUSH_SQ-取消派单推送狮桥,EXCEPTION_REVIEW_PUSH_SQ-异常审批结果推送狮桥,RECEIPT_PUSH_CRM-回单推送CRM,OUTBOUND_PUSH_WMS-出库推送WMS',
  `biz_no` VARCHAR(64) NOT NULL COMMENT '业务单号,任务单号',
  `target_system` VARCHAR(16) NOT NULL COMMENT '目标系统:SQ/CRM/WMS',
  `request_url` VARCHAR(255) DEFAULT NULL COMMENT '请求地址',
  `request_body` TEXT COMMENT '请求报文JSON',
  `response_body` TEXT COMMENT '响应报文JSON',
  `retry_count` INT NOT NULL DEFAULT 0 COMMENT '已重试次数',
  `max_retry_count` INT NOT NULL DEFAULT 5 COMMENT '最大重试次数',
  `next_retry_time` DATETIME DEFAULT NULL COMMENT '下次重试时间,成功记录为空',
  `status` VARCHAR(16) NOT NULL DEFAULT 'WAIT' COMMENT '状态:WAIT-待重试,SUCCESS-调用成功,FAIL-调用失败',
  `last_error` VARCHAR(500) DEFAULT NULL COMMENT '最近一次错误信息',
  `create_id` BIGINT DEFAULT NULL COMMENT '创建人ID',
  `create_name` VARCHAR(64) DEFAULT NULL COMMENT '创建人姓名',
  `create_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_id` BIGINT DEFAULT NULL COMMENT '更新人ID',
  `update_name` VARCHAR(64) DEFAULT NULL COMMENT '更新人姓名',
  `update_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  `carrier_id` BIGINT DEFAULT NULL COMMENT '承运商ID,承运商接口外呼补偿时按承运商过滤',
  PRIMARY KEY (`id`),
  KEY `idx_orr_biz_no` (`biz_no`),
  KEY `idx_orr_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='外呼调用记录表';

-- ---------------------------------------------------------------------
-- 18. inbound_call_log 入站调用日志表
-- ---------------------------------------------------------------------
CREATE TABLE `inbound_call_log` (
  `id` BIGINT NOT NULL AUTO_INCREMENT COMMENT '主键',
  `source_system` VARCHAR(16) NOT NULL COMMENT '来源系统:CRM-客户关系管理,SHIQIAO-狮桥TMS,WMS-仓储管理系统',
  `api_path` VARCHAR(128) NOT NULL COMMENT '接口路径',
  `api_name` VARCHAR(64) DEFAULT NULL COMMENT '接口中文名',
  `biz_type` VARCHAR(32) DEFAULT NULL COMMENT '业务类型:TASK_RECEIVE-发运任务下发,TASK_CANCEL-任务取消,TASK_CANCEL_CHECK-取消校验,ESIGN_SYNC-电子签同步,RECEIPT_SYNC-回单同步,DRIVER_SYNC-司机同步,TRACKING_REPORT-在途点位上报,DRIVER_ARRIVE-司机到达上报,TASK_ACCEPT-承运商接单,TASK_PICKUP-提车上报,OUTBOUND_STATUS-出库状态',
  `biz_no` VARCHAR(64) DEFAULT NULL COMMENT '业务单号,任务单号',
  `request_body` TEXT COMMENT '请求报文JSON',
  `response_body` TEXT COMMENT '响应报文JSON',
  `result_status` VARCHAR(16) NOT NULL DEFAULT 'SUCCESS' COMMENT '调用结果:SUCCESS-处理成功,FAIL-处理失败',
  `error_message` VARCHAR(500) DEFAULT NULL COMMENT '失败原因',
  `duration` INT DEFAULT NULL COMMENT '处理耗时,毫秒',
  `source_ip` VARCHAR(64) DEFAULT NULL COMMENT '来源IP',
  `create_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '调用时间',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
  PRIMARY KEY (`id`),
  KEY `idx_icl_biz_no` (`biz_no`),
  KEY `idx_icl_status` (`result_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='入站调用日志表';

-- ---------------------------------------------------------------------
-- 19. operation_log 平台内部操作日志表
-- ---------------------------------------------------------------------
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

SET FOREIGN_KEY_CHECKS = 1;
