-- 验证车业务类型（VALIDATION，来源 VDM）及提车/到达当前生效照片字段迁移
-- 含：表结构增补（幂等）、预置「验证车专员」角色及数据权限、2 条验证车演示数据
SET NAMES utf8mb4;

DROP PROCEDURE IF EXISTS stp_migrate_20261218_validation_task;
DELIMITER $$
CREATE PROCEDURE stp_migrate_20261218_validation_task()
BEGIN
  -- 1. shipping_task 新增 VDM/验证车与照片字段
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'apply_time'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `apply_time` DATETIME DEFAULT NULL COMMENT 'VDM申请时间' AFTER `apply_no`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'applicant_name'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `applicant_name` VARCHAR(64) DEFAULT NULL COMMENT '申请人(VDM)' AFTER `apply_time`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'applicant_id'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `applicant_id` VARCHAR(64) DEFAULT NULL COMMENT '申请人ID(VDM)' AFTER `applicant_name`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'transport_mode'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `transport_mode` TINYINT DEFAULT NULL COMMENT '运送方式:1-人工驾送,2-物流托运' AFTER `ship_method`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'carrier_plate_no'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `carrier_plate_no` VARCHAR(24) DEFAULT NULL COMMENT '承运托运车牌号(物流托运时狮桥回传)' AFTER `transport_no`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'pickup_photos'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `pickup_photos` JSON DEFAULT NULL COMMENT '当前生效提车照片URL列表' AFTER `ship_time`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'arrive_photos'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `arrive_photos` JSON DEFAULT NULL COMMENT '当前生效到达照片URL列表' AFTER `arrive_time`;
  END IF;

  -- 2. shipping_task_vehicle 新增 VDM 验证车车辆字段
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task_vehicle' AND COLUMN_NAME = 'internal_no'
  ) THEN
    ALTER TABLE `shipping_task_vehicle`
      ADD COLUMN `internal_no` VARCHAR(64) DEFAULT NULL COMMENT '内部编号(VDM)' AFTER `vin`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task_vehicle' AND COLUMN_NAME = 'vehicle_form'
  ) THEN
    ALTER TABLE `shipping_task_vehicle`
      ADD COLUMN `vehicle_form` VARCHAR(64) DEFAULT NULL COMMENT '车辆形态(VDM)' AFTER `internal_no`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task_vehicle' AND COLUMN_NAME = 'current_warehouse'
  ) THEN
    ALTER TABLE `shipping_task_vehicle`
      ADD COLUMN `current_warehouse` VARCHAR(128) DEFAULT NULL COMMENT '当前仓库(VDM)' AFTER `vehicle_form`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task_vehicle' AND COLUMN_NAME = 'vehicle_owner'
  ) THEN
    ALTER TABLE `shipping_task_vehicle`
      ADD COLUMN `vehicle_owner` VARCHAR(64) DEFAULT NULL COMMENT '当前车辆负责人(VDM)' AFTER `current_warehouse`;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task_vehicle' AND COLUMN_NAME = 'vehicle_status'
  ) THEN
    ALTER TABLE `shipping_task_vehicle`
      ADD COLUMN `vehicle_status` VARCHAR(64) DEFAULT NULL COMMENT '当前车辆状态(VDM)' AFTER `vehicle_owner`;
  END IF;

  -- 3. 预置「验证车专员」角色（仅验证车数据权限）
  IF NOT EXISTS (
    SELECT 1 FROM `sys_role` WHERE `role_code` = 'PLATFORM_VALIDATION' AND `deleted` = 0
  ) THEN
    INSERT INTO `sys_role` (`role_code`, `role_name`, `role_kind`, `remark`, `status`, `builtin`, `create_name`, `update_name`)
    VALUES ('PLATFORM_VALIDATION', '验证车专员', 'PLATFORM', '仅限查看与跟进 VDM 验证车运输任务', 1, 0, '系统初始化', '系统初始化');

    SET @val_role_id = LAST_INSERT_ID();

    INSERT IGNORE INTO `sys_role_perm` (`role_id`, `perm_code`) VALUES
      (@val_role_id, 'dashboard:view'),
      (@val_role_id, 'tasks:view'),
      (@val_role_id, 'tasks:export'),
      (@val_role_id, 'tracking:view'),
      (@val_role_id, 'exceptions:view'),
      (@val_role_id, 'exceptions:review'),
      (@val_role_id, 'freight:view'),
      (@val_role_id, 'freight:export'),
      (@val_role_id, 'reports:view'),
      (@val_role_id, 'reports:export');

    INSERT IGNORE INTO `sys_role_data` (`role_id`, `data_type`, `data_value`) VALUES
      (@val_role_id, 'TASK_TYPE', 'VALIDATION'),
      (@val_role_id, 'CARRIER', '*');
  END IF;

  -- 4. 演示数据 1：验证车 · 人工驾送 · 在途（最后点不触发超时）
  IF NOT EXISTS (
    SELECT 1 FROM `shipping_task` WHERE `task_no` = 'FY202612189001'
  ) THEN
    INSERT INTO `shipping_task` (
      `task_no`, `task_source`, `task_type`, `apply_no`, `apply_time`, `applicant_name`, `applicant_id`,
      `transport_no`, `customer_name`, `delivery_area`, `delivery_address`, `receiver_name`, `receiver_phone`,
      `ship_method`, `transport_mode`, `pickup_area`, `pickup_address`, `pickup_contact`, `pickup_phone`, `ship_location`,
      `start_longitude`, `start_latitude`, `end_longitude`, `end_latitude`,
      `customer_expected_pickup_time`, `plan_pickup_date`, `ship_time`, `pickup_photos`,
      `predicted_arrive_time`, `remaining_minutes`, `carrier_id`, `driver_id`,
      `plan_freight`, `route_mileage`, `status`, `need_esign`, `remark`, `create_name`, `update_name`, `create_time`
    ) VALUES (
      'FY202612189001', 'VDM', 'VALIDATION', 'VDM-20261217-001', '2026-12-17 09:30:00', '林宇轩', 'EMP-RD-1028',
      'SQ202612179001', '整车试验部', '黑龙江省|黑河市|爱辉区', '黑龙江省黑河市爱辉区寒区汽车试验基地2号门', '孙明哲', '+8613804569001',
      '人工驾送', 1, '安徽省|合肥市|肥西县', '安徽省合肥市肥西县深向智能制造基地试制中心', '周启航', '+8613605519001', '合肥试制中心A库',
      117.168420, 31.701250, 127.528260, 50.245180,
      '2026-12-18 08:00:00', '2026-12-18', '2026-12-18 07:30:00',
      JSON_ARRAY('https://images.unsplash.com/photo-1601584115197-04ecc0da31d7?w=800', 'https://images.unsplash.com/photo-1586528116311-ad8dd3c8310d?w=800'),
      '2026-12-23 18:00:00', 4860, 1, 1,
      9240.00, 2640.00, 'IN_TRANSIT', 0, '冬季高寒标定验证车，需核对电池保温工况后发车', 'VDM 系统', '狮桥物流', '2026-12-17 09:35:00'
    );
    SET @val_task_1 = LAST_INSERT_ID();

    INSERT INTO `shipping_task_vehicle` (
      `task_id`, `task_no`, `vin`, `internal_no`, `vehicle_form`, `current_warehouse`, `vehicle_owner`, `vehicle_status`,
      `plan_freight`, `ship_location`, `create_name`, `update_name`
    ) VALUES (
      @val_task_1, 'FY202612189001', 'LDPVAL20261218001', 'VDM-INT-2026-018', '整车标定样车', '合肥试制中心A库', '林宇轩', '待转场试验',
      9240.00, '合肥试制中心A库', 'VDM 系统', 'VDM 系统'
    );

    INSERT INTO `task_status_log` (`task_id`, `task_no`, `from_status`, `to_status`, `source`, `operator`, `remark`, `photos`, `create_name`, `update_name`, `create_time`) VALUES
      (@val_task_1, 'FY202612189001', NULL, 'DISPATCHED', 'VDM', 'VDM 系统', '接收 VDM 验证车发运申请并自动派单至狮桥物流股份有限公司', NULL, 'VDM 系统', 'VDM 系统', '2026-12-17 09:35:00'),
      (@val_task_1, 'FY202612189001', 'DISPATCHED', 'CARRIER_ACCEPTED', 'SQ', '狮桥物流', '承运商确认接单，分配司机：陈建国，计划提车 2026-12-18，承运单号 SQ202612179001', NULL, '狮桥物流', '狮桥物流', '2026-12-17 11:10:00'),
      (@val_task_1, 'FY202612189001', 'CARRIER_ACCEPTED', 'PICKED', 'SQ', '陈建国', '司机确认提车，实际提车时间 2026-12-18 07:30:00，2 张提车照片已同步', JSON_ARRAY('https://images.unsplash.com/photo-1601584115197-04ecc0da31d7?w=800', 'https://images.unsplash.com/photo-1586528116311-ad8dd3c8310d?w=800'), '陈建国', '陈建国', '2026-12-18 07:30:00'),
      (@val_task_1, 'FY202612189001', 'PICKED', 'IN_TRANSIT', 'STP', 'STP 系统', '验证车不经 WMS 出库，提车完成自动进入在途', NULL, 'STP 系统', 'STP 系统', '2026-12-18 07:30:01');

    INSERT INTO `transport_track` (`task_id`, `task_no`, `transport_no`, `longitude`, `latitude`, `location_desc`, `speed`, `report_time`, `create_name`, `update_name`) VALUES
      (@val_task_1, 'FY202612189001', 'SQ202612179001', 117.168420, 31.701250, '安徽省合肥市肥西县深向智能制造基地试制中心', 0, '2026-12-18 07:30:00', '狮桥物流', '狮桥物流'),
      (@val_task_1, 'FY202612189001', 'SQ202612179001', 117.392100, 32.918500, '安徽省蚌埠市G3京台高速涂山怀远服务区', 78, '2026-12-18 09:00:00', '狮桥物流', '狮桥物流');
  END IF;

  -- 5. 演示数据 2：验证车 · 物流托运 · 已到达（含托运车牌号、提车/到达照片、最后轨迹点时间=到达时间、到达回传 VDM 记录）
  IF NOT EXISTS (
    SELECT 1 FROM `shipping_task` WHERE `task_no` = 'FY202612189002'
  ) THEN
    INSERT INTO `shipping_task` (
      `task_no`, `task_source`, `task_type`, `apply_no`, `apply_time`, `applicant_name`, `applicant_id`,
      `transport_no`, `carrier_plate_no`, `customer_name`, `delivery_area`, `delivery_address`, `receiver_name`, `receiver_phone`,
      `ship_method`, `transport_mode`, `pickup_area`, `pickup_address`, `pickup_contact`, `pickup_phone`, `ship_location`,
      `start_longitude`, `start_latitude`, `end_longitude`, `end_latitude`,
      `customer_expected_pickup_time`, `plan_pickup_date`, `ship_time`, `pickup_photos`,
      `arrive_time`, `arrive_photos`, `predicted_arrive_time`, `remaining_minutes`, `carrier_id`, `driver_id`,
      `plan_freight`, `route_mileage`, `actual_mileage`, `actual_start_address`, `actual_start_longitude`, `actual_start_latitude`,
      `actual_end_address`, `actual_end_longitude`, `actual_end_latitude`, `actual_calc_freight`,
      `status`, `need_esign`, `remark`, `create_name`, `update_name`, `create_time`
    ) VALUES (
      'FY202612189002', 'VDM', 'VALIDATION', 'VDM-20261215-008', '2026-12-15 14:20:00', '陈思远', 'EMP-RD-1056',
      'SQ202612159002', '皖A·8921挂', '底盘测试部', '江苏省|苏州市|昆山市', '江苏省苏州市昆山市花桥镇中汽研华东试验场东门', '陆嘉诚', '+8613905129002',
      '物流托运', 2, '安徽省|合肥市|肥西县', '安徽省合肥市肥西县深向智能制造基地试制中心', '周启航', '+8613605519001', '合肥试制中心B库',
      117.168420, 31.701250, 121.095430, 31.298120,
      '2026-12-16 09:00:00', '2026-12-16', '2026-12-16 10:15:00',
      JSON_ARRAY('https://images.unsplash.com/photo-1519003722824-194d4455a60c?w=800'),
      '2026-12-17 15:20:00',
      JSON_ARRAY('https://images.unsplash.com/photo-1565043666747-69f6646db940?w=800', 'https://images.unsplash.com/photo-1553413077-190dd305871c?w=800'),
      '2026-12-17 16:30:00', NULL, 1, 2,
      1522.50, 435.00, 438.20, '安徽省合肥市肥西县深向智能制造基地试制中心', 117.1684200, 31.7012500,
      '江苏省苏州市昆山市花桥镇中汽研华东试验场东门', 121.0954300, 31.2981200, 1533.70,
      'ARRIVED', 0, '底盘耐久性验证车，板车托运至昆山试验场', 'VDM 系统', '狮桥物流', '2026-12-15 14:25:00'
    );
    SET @val_task_2 = LAST_INSERT_ID();

    INSERT INTO `shipping_task_vehicle` (
      `task_id`, `task_no`, `vin`, `internal_no`, `vehicle_form`, `current_warehouse`, `vehicle_owner`, `vehicle_status`,
      `plan_freight`, `ship_location`, `create_name`, `update_name`
    ) VALUES (
      @val_task_2, 'FY202612189002', 'LDPVAL20261218002', 'VDM-INT-2026-021', '底盘骡车', '合肥试制中心B库', '陈思远', '试验场待验收',
      1522.50, '合肥试制中心B库', 'VDM 系统', 'VDM 系统'
    );

    INSERT INTO `task_status_log` (`task_id`, `task_no`, `from_status`, `to_status`, `source`, `operator`, `remark`, `photos`, `create_name`, `update_name`, `create_time`) VALUES
      (@val_task_2, 'FY202612189002', NULL, 'DISPATCHED', 'VDM', 'VDM 系统', '接收 VDM 验证车发运申请并自动派单至狮桥物流股份有限公司', NULL, 'VDM 系统', 'VDM 系统', '2026-12-15 14:25:00'),
      (@val_task_2, 'FY202612189002', 'DISPATCHED', 'CARRIER_ACCEPTED', 'SQ', '狮桥物流', '承运商确认接单，分配司机：刘志强，托运车牌：皖A·8921挂，计划提车 2026-12-16，承运单号 SQ202612159002', NULL, '狮桥物流', '狮桥物流', '2026-12-15 16:00:00'),
      (@val_task_2, 'FY202612189002', 'CARRIER_ACCEPTED', 'PICKED', 'SQ', '刘志强', '司机确认提车，实际提车时间 2026-12-16 10:15:00，1 张提车照片已同步', JSON_ARRAY('https://images.unsplash.com/photo-1519003722824-194d4455a60c?w=800'), '刘志强', '刘志强', '2026-12-16 10:15:00'),
      (@val_task_2, 'FY202612189002', 'PICKED', 'IN_TRANSIT', 'STP', 'STP 系统', '验证车不经 WMS 出库，提车完成自动进入在途', NULL, 'STP 系统', 'STP 系统', '2026-12-16 10:15:01'),
      (@val_task_2, 'FY202612189002', 'IN_TRANSIT', 'ARRIVED', 'SQ', '刘志强', '司机确认到达，实际里程 438.2 km，到达时间 2026-12-17 15:20:00，2 张到达照片已同步', JSON_ARRAY('https://images.unsplash.com/photo-1565043666747-69f6646db940?w=800', 'https://images.unsplash.com/photo-1553413077-190dd305871c?w=800'), '刘志强', '刘志强', '2026-12-17 15:20:00');

    INSERT INTO `transport_track` (`task_id`, `task_no`, `transport_no`, `longitude`, `latitude`, `location_desc`, `speed`, `report_time`, `create_name`, `update_name`) VALUES
      (@val_task_2, 'FY202612189002', 'SQ202612159002', 117.168420, 31.701250, '安徽省合肥市肥西县深向智能制造基地试制中心', 0, '2026-12-16 10:15:00', '狮桥物流', '狮桥物流'),
      (@val_task_2, 'FY202612189002', 'SQ202612159002', 118.796877, 32.060255, '江苏省南京市G42沪蓉高速汤山服务区', 72, '2026-12-16 14:40:00', '狮桥物流', '狮桥物流'),
      (@val_task_2, 'FY202612189002', 'SQ202612159002', 121.095430, 31.298120, '江苏省苏州市昆山市花桥镇中汽研华东试验场东门', 0, '2026-12-17 15:20:00', '狮桥物流', '狮桥物流');

    INSERT INTO `outbound_retry_record` (
      `biz_type`, `biz_no`, `target_system`, `request_url`, `request_body`, `response_body`,
      `retry_count`, `max_retry_count`, `next_retry_time`, `status`, `carrier_id`, `create_name`, `update_name`
    ) VALUES (
      'VDM_ARRIVE_PUSH', 'FY202612189002', 'VDM', NULL,
      JSON_OBJECT(
        'event', 'ARRIVED',
        'taskNo', 'FY202612189002',
        'applyNo', 'VDM-20261215-008',
        'vin', 'LDPVAL20261218002',
        'internalNo', 'VDM-INT-2026-021',
        'arriveTime', '2026-12-17 15:20:00',
        'actualEndAddress', '江苏省苏州市昆山市花桥镇中汽研华东试验场东门',
        'actualMileage', 438.2,
        'applicantName', '陈思远',
        'applicantId', 'EMP-RD-1056',
        'vehicleOwner', '陈思远',
        'receiverName', '陆嘉诚',
        'receiverPhone', '+8613905129002'
      ),
      JSON_OBJECT('code', '00000', 'message', 'VDM 到达通知模拟推送成功'),
      0, 5, NULL, 'SUCCESS', 1, 'STP 系统', 'STP 系统'
    );
  END IF;
END$$
DELIMITER ;

CALL stp_migrate_20261218_validation_task();
DROP PROCEDURE IF EXISTS stp_migrate_20261218_validation_task;
