-- =====================================================================
-- STP 智能运输管理平台 · 演示种子数据（中文演示语境：深向重卡 · 安徽合肥发运）
-- 前置: 先执行 schema.sql，再执行本文件: mysql -u root -p < seed.sql
-- 内容: 3 承运商 / 6 司机(含多对多与狮桥同步) / 13 任务(覆盖全部状态,均为一车一单,任务 12/13 演示一签多 VIN)
--       / 在途轨迹 / 运费单(待对账+已对账+调整记录) / 电子签(物流交接单承运商提车后同步、客户交接单司机到达后同步,签署状态 CRM 原文透传)
-- =====================================================================
USE tms_vehicle;

SET FOREIGN_KEY_CHECKS = 0;
TRUNCATE TABLE sys_sequences;
TRUNCATE TABLE esign_record;
TRUNCATE TABLE esign_flow;
TRUNCATE TABLE freight_adjust_log;
TRUNCATE TABLE freight_bill;
TRUNCATE TABLE transport_track;
TRUNCATE TABLE task_status_log;
TRUNCATE TABLE dispatch_record;
TRUNCATE TABLE shipping_task_vehicle;
TRUNCATE TABLE shipping_task;
TRUNCATE TABLE driver;
TRUNCATE TABLE carrier;
SET FOREIGN_KEY_CHECKS = 1;

-- ---------------------------------------------------------------------
-- 1. 承运商（3 个，CAR-003 已停用用于演示停用拦截派单）
-- ---------------------------------------------------------------------
INSERT INTO carrier (carrier_code, carrier_name, contact_person, contact_phone, cooperation_routes, status, remark, create_name, create_time) VALUES
('CAR-001', '狮桥物流股份有限公司',   '张伟', '+8613800000001', '合肥—华东、合肥—华南', 1, '整车运力充足，主力承运商', '系统管理员', '2026-09-01 09:00:00'),
('CAR-002', '安捷整车运输有限公司',   '李娜', '+8613800000002', '合肥—华中',           1, NULL,                       '系统管理员', '2026-09-03 10:30:00'),
('CAR-003', '中远冷链物流有限公司',   '王强', '+8613800000003', '合肥—华北',           0, '新能源专线运输，合同暂停中，暂停派单', '系统管理员', '2026-09-10 14:00:00');

-- ---------------------------------------------------------------------
-- 2. 司机（6 个，每个司机只归属一家承运商；马晓峰 source=2 狮桥同步；孙卫东已停用）
-- ---------------------------------------------------------------------
INSERT INTO driver (driver_name, phone, id_card, carrier_id, license_no, license_type, license_valid_from, license_valid_to, source, status, remark, create_name, create_time) VALUES
('陈建国', '+8613911110001', '340104199001011234', 1, '340100199001011234', 'A2', '2020-06-01', '2026-06-30', 1, 1, '驾龄15年，金牌司机', '系统管理员', '2026-09-01 09:30:00'),
('刘志强', '+8613911110002', '340104199202022345', 1, '340100199202022345', 'A2', '2021-03-10', '2027-03-10', 1, 1, NULL, '系统管理员', '2026-09-01 09:35:00'),
('王海涛', '+8613911110003', '340104198803033456', 2, '340100198803033456', 'A2', '2019-01-15', '2027-01-15', 1, 1, NULL, '系统管理员', '2026-09-03 11:00:00'),
('马晓峰', '+8613911110004', '340104199104044567', 1, '340100199104044567', 'A2', '2022-05-20', '2028-05-20', 2, 1, '狮桥系统同步司机', '狮桥物流', '2026-09-05 15:00:00'),
('周德顺', '+8613911110005', '340104198505055678', 3, '340100198505055678', 'A2', '2018-08-01', '2026-08-01', 1, 1, NULL, '系统管理员', '2026-09-10 14:30:00'),
('孙卫东', '+8613911110006', '340104199508088901', 3, '340100199508088901', 'A2', '2024-04-01', '2030-04-01', 1, 0, '车辆年检中，暂停接单', '系统管理员', '2026-09-22 15:00:00');

-- ---------------------------------------------------------------------
-- 3. 发运任务（13 条，覆盖全部 9 种状态；均为一车一单，任务 12/13 同属发运申请 APPLY-20261020-001 用于一签多 VIN 演示）
--    公共语境：深向重卡自合肥工厂发运；mileage 为 CRM 发运申请下发的线路里程
--    字段口径：只填该状态阶段业务上应存在的值——待派单无承运商/司机/承运单号，到达前无到达时间与实际里程，
--              未延期不记延期时间；已提车起补实际起点，已出库/在途补预计剩余分钟
-- ---------------------------------------------------------------------
INSERT INTO shipping_task
(task_no, apply_no, order_no, customer_name, region, sales_person, sales_phone, delivery_area, delivery_address, receiver_phone,
 factory, storage_location, ship_method, ship_location, plan_pickup_date, outbound_date, ship_time, arrive_time, finish_time,
 carrier_id, driver_id, plan_freight, mileage, actual_freight, status, cancel_reason, cancel_time, remark, version, create_name, create_time) VALUES
-- 1 待派单
('FY202610190001','APPLY-20261019-001','SO-2610-0101','合肥星辉运输有限公司','华东','吴敏','+8613700000001','江苏省苏州市','苏州市相城区太阳路国际汽车城','+8613612340001',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号',NULL,NULL,NULL,NULL,NULL,
 NULL,NULL,8500.00,385.00,NULL,'WAIT_DISPATCH',NULL,NULL,'客户急单，优先安排',0,'CRM 系统','2026-10-19 09:12:00'),
-- 2 待派单
('FY202610190002','APPLY-20261019-002','SO-2610-0102','杭州启达供应链有限公司','华东','吴敏','+8613700000001','浙江省杭州市','杭州市萧山区宁围街道鸿宁路1899号','+8613612340002',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号',NULL,NULL,NULL,NULL,NULL,
 NULL,NULL,8800.00,420.00,NULL,'WAIT_DISPATCH',NULL,NULL,'客户要求周内送达',0,'CRM 系统','2026-10-19 09:30:00'),
-- 3 待派单
('FY202610190003','APPLY-20261019-003','SO-2610-0104','郑州中远汽车贸易有限公司','华中','张倩','+8613700000002','河南省郑州市','郑州市管城回族区经开第十七大街58号','+8613612340003',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号',NULL,NULL,NULL,NULL,NULL,
 NULL,NULL,9200.00,480.00,NULL,'WAIT_DISPATCH',NULL,NULL,NULL,0,'CRM 系统','2026-10-19 10:05:00'),
-- 4 已派单
('FY202610180001','APPLY-20261018-001','SO-2610-0105','上海鸿运物流有限公司','华东','吴敏','+8613700000001','上海市','上海市浦东新区沪南公路2000号','+8613612340004',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号',NULL,NULL,NULL,NULL,NULL,
 1,NULL,8500.00,470.00,NULL,'DISPATCHED',NULL,NULL,'明日提车',1,'CRM 系统','2026-10-18 08:30:00'),
-- 5 承运商已接单
('FY202610180002','APPLY-20261018-002','SO-2610-0106','长沙恒通汽车销售有限公司','华中','张倩','+8613700000002','湖南省长沙市','长沙市长沙县黄花镇大路村物流园','+8613612340005',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号','2026-10-19',NULL,NULL,NULL,NULL,
 1,1,9800.00,640.00,NULL,'CARRIER_ACCEPTED',NULL,NULL,NULL,2,'CRM 系统','2026-10-18 09:00:00'),
-- 6 已提车
('FY202610170001','APPLY-20261017-001','SO-2610-0107','上海锦辉汽车销售有限公司','华东','吴敏','+8613700000001','上海市','上海市青浦区华新镇嘉松中路4588号','+8613612340008',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号','2026-10-17',NULL,'2026-10-17 14:20:00',NULL,NULL,
 2,3,7800.00,455.00,NULL,'PICKED',NULL,NULL,NULL,4,'CRM 系统','2026-10-17 09:00:00'),
-- 7 已出库（承运商已停用，演示“停用拦截新派单、在途不受影响”）
('FY202610160001','APPLY-20261016-001','SO-2610-0108','北京中恒汽车销售有限公司','华北','李锐','+8613700000003','北京市','北京市顺义区顺平路566号','+8613612340009',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号','2026-10-16','2026-10-16 15:10:00','2026-10-16 14:20:00',NULL,NULL,
 3,5,11500.00,1080.00,NULL,'OUTBOUND',NULL,NULL,'承运商合作暂停，在途运单继续执行',4,'CRM 系统','2026-10-16 08:40:00'),
-- 8 在途（司机为狮桥同步来源）
('FY202610150001','APPLY-20261015-001','SO-2610-0109','上海浦江汽车销售有限公司','华东','吴敏','+8613700000001','上海市','上海市嘉定区安亭镇墨玉南路888号','+8613612340006',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号','2026-10-15','2026-10-15 16:10:00','2026-10-15 15:32:00',NULL,NULL,
 1,4,8600.00,460.00,NULL,'IN_TRANSIT',NULL,NULL,NULL,5,'CRM 系统','2026-10-15 10:00:00'),
-- 9 已到达（待对账运费单）
('FY202610140001','APPLY-20261014-001','SO-2610-0110','济南明湖汽车贸易有限公司','华东','吴敏','+8613700000001','山东省济南市','济南市历城区郭店街道临港路1号','+8613612340010',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号','2026-10-14','2026-10-14 14:50:00','2026-10-14 14:05:00','2026-10-18 10:30:00',NULL,
 2,3,9600.00,640.00,9600.00,'ARRIVED',NULL,NULL,'京台高速封路绕行，晚于预测到达 18 小时',8,'CRM 系统','2026-10-14 09:00:00'),
-- 10 已完结（运费单已对账且存在调整记录）
('FY202610130001','APPLY-20261013-001','SO-2610-0111','武汉顺凯汽车销售服务有限公司','华中','张倩','+8613700000002','湖北省武汉市','武汉市东西湖区金北一路特1号','+8613612340014',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号','2026-10-13','2026-10-13 15:00:00','2026-10-13 14:20:00','2026-10-14 09:30:00','2026-10-14 16:30:00',
 1,1,9800.00,620.00,9800.00,'FINISHED',NULL,NULL,NULL,7,'CRM 系统','2026-10-13 10:00:00'),
-- 11 已取消（在途取消：取消前任务已在途，物流交接单时机成立，演示取消联动）
('FY202610120001','APPLY-20261012-001','SO-2610-0112','广州华南方舟汽车有限公司','华南','王鹏','+8613700000004','广东省广州市','广州市黄埔区开发大道东1号','+8613612340016',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号','2026-10-12','2026-10-12 10:00:00','2026-10-12 10:30:00',NULL,NULL,
 1,1,13500.00,1250.00,NULL,'CANCELLED','在途取消，客户改自提','2026-10-12 11:00:00','在途取消演示：电子签联动置已过期/已废弃',1,'CRM 系统','2026-10-12 08:00:00'),
-- 12 在途（一签多 VIN：与任务 13 同属发运申请 APPLY-20261020-001，一份电子签覆盖两台车）
('FY202610200001','APPLY-20261020-001','SO-2610-0113','郑州中昊汽车贸易有限公司','华中','张倩','+8613700000002','河南省郑州市','郑州市管城回族区经开第十七大街66号','+8613612340017',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号','2026-10-20','2026-10-20 14:40:00','2026-10-20 15:05:00',NULL,NULL,
 2,3,8900.00,520.00,NULL,'IN_TRANSIT',NULL,NULL,NULL,1,'CRM 系统','2026-10-20 09:10:00'),
-- 13 在途（同上，一签多 VIN 演示）
('FY202610200002','APPLY-20261020-001','SO-2610-0114','郑州中昊汽车贸易有限公司','华中','张倩','+8613700000002','河南省郑州市','郑州市管城回族区经开第十七大街66号','+8613612340018',
 '深向科技合肥工厂','合肥整车库','送车','合肥市包河区上海路88号','2026-10-20','2026-10-20 14:40:00','2026-10-20 15:05:00',NULL,NULL,
 2,3,8900.00,522.00,NULL,'IN_TRANSIT',NULL,NULL,NULL,1,'CRM 系统','2026-10-20 09:10:00');

-- 演示数据：提车信息与「提车点管理」中的合肥-生产库保持一致（实际由 CRM 发运申请下发）
UPDATE shipping_task
   SET pickup_area = '安徽省|合肥市|蜀山区',
       pickup_address = '安徽省合肥市蜀山区锦绣社区江淮重卡厂',
       pickup_contact = '刘海滨',
       pickup_phone = '+8617755101872';

UPDATE shipping_task
   SET receiver_name = CASE id
     WHEN 1 THEN '陈建国' WHEN 2 THEN '陈晓峰' WHEN 3 THEN '赵鹏飞'
     WHEN 4 THEN '张伟' WHEN 5 THEN '刘洋' WHEN 6 THEN '陈晨'
     WHEN 7 THEN '王磊' WHEN 8 THEN '周杰' WHEN 9 THEN '李强'
     WHEN 10 THEN '吴昊' WHEN 11 THEN '陈宇'
     WHEN 12 THEN '赵磊' WHEN 13 THEN '赵磊'
     ELSE receiver_name END
 WHERE id BETWEEN 1 AND 13;

-- 流程节点演示值：CRM 起终点坐标、承运商接单回填、司机提车、到达实际起终点与里程
UPDATE shipping_task
   SET start_longitude = 117.309600, start_latitude = 31.821200
 WHERE id BETWEEN 1 AND 13;

UPDATE shipping_task
   SET end_longitude = CASE id
     WHEN 1 THEN 120.642400 WHEN 2 THEN 120.270000 WHEN 3 THEN 113.763000
     WHEN 4 THEN 121.575000 WHEN 5 THEN 113.225000 WHEN 6 THEN 121.225000
     WHEN 7 THEN 116.710000 WHEN 8 THEN 121.165000 WHEN 9 THEN 117.236000
     WHEN 10 THEN 114.130000 WHEN 11 THEN 113.540000 WHEN 12 THEN 113.764000
     WHEN 13 THEN 113.764000 END,
       end_latitude = CASE id
     WHEN 1 THEN 31.421000 WHEN 2 THEN 30.230000 WHEN 3 THEN 34.716000
     WHEN 4 THEN 31.175000 WHEN 5 THEN 28.220000 WHEN 6 THEN 31.240000
     WHEN 7 THEN 40.170000 WHEN 8 THEN 31.292000 WHEN 9 THEN 36.758000
     WHEN 10 THEN 30.660000 WHEN 11 THEN 23.070000 WHEN 12 THEN 34.716000
     WHEN 13 THEN 34.716000 END
 WHERE id BETWEEN 1 AND 13;

UPDATE shipping_task
   SET transport_no = CONCAT('SQ', DATE_FORMAT(create_time, '%Y%m%d'), LPAD(id, 4, '0')),
       estimated_arrive_time = CASE id
     WHEN 5 THEN '2026-10-20 18:00:00' WHEN 6 THEN '2026-10-18 12:00:00'
     WHEN 7 THEN '2026-10-19 12:00:00' WHEN 8 THEN '2026-10-16 18:00:00'
     WHEN 9 THEN '2026-10-15 20:00:00' WHEN 10 THEN '2026-10-14 12:00:00'
     WHEN 11 THEN '2026-10-15 12:00:00' WHEN 12 THEN '2026-10-21 18:00:00'
     WHEN 13 THEN '2026-10-21 18:00:00' END
 WHERE id BETWEEN 4 AND 13;

UPDATE shipping_task
   SET ship_time = '2026-10-12 10:10:00', outbound_date = '2026-10-12 10:15:00'
 WHERE id = 11;
UPDATE shipping_task SET ship_time = '2026-10-20 11:00:00' WHERE id IN (12, 13);

UPDATE shipping_task
   SET actual_mileage = 648.60,
       actual_start_address = pickup_address,
       actual_start_longitude = start_longitude,
       actual_start_latitude = start_latitude,
       actual_end_address = delivery_address,
       actual_end_longitude = end_longitude,
       actual_end_latitude = end_latitude
 WHERE id = 9;

UPDATE shipping_task
   SET actual_mileage = 631.40,
       actual_start_address = pickup_address,
       actual_start_longitude = start_longitude,
       actual_start_latitude = start_latitude,
       actual_end_address = delivery_address,
       actual_end_longitude = end_longitude,
       actual_end_latitude = end_latitude
 WHERE id = 10;

-- 路线预算里程（route_mileage）：初始继承 CRM 计划里程，起终点编辑后再按最新坐标重算
UPDATE shipping_task
   SET route_mileage = mileage
 WHERE id BETWEEN 1 AND 13;

-- 客户预计提车时间：CRM 发运申请下发，全部任务均有值
UPDATE shipping_task
   SET customer_expected_pickup_time = CASE id
     WHEN 1 THEN '2026-10-21 09:00:00' WHEN 2 THEN '2026-10-21 09:00:00' WHEN 3 THEN '2026-10-22 09:00:00'
     WHEN 4 THEN '2026-10-19 09:00:00' WHEN 5 THEN '2026-10-19 09:00:00' WHEN 6 THEN '2026-10-17 09:00:00'
     WHEN 7 THEN '2026-10-16 09:00:00' WHEN 8 THEN '2026-10-15 09:00:00' WHEN 9 THEN '2026-10-14 09:00:00'
     WHEN 10 THEN '2026-10-13 09:00:00' WHEN 11 THEN '2026-10-12 09:00:00'
     WHEN 12 THEN '2026-10-20 09:00:00' WHEN 13 THEN '2026-10-20 09:00:00' END
 WHERE id BETWEEN 1 AND 13;

-- 已提车及之后：实际起点取提车点（司机提车即记录，与到达后的实际终点成对）
UPDATE shipping_task
   SET actual_start_address = pickup_address,
       actual_start_longitude = start_longitude,
       actual_start_latitude = start_latitude
 WHERE id IN (6, 7, 8, 9, 10, 11, 12, 13);

-- 已出库/在途：预计剩余分钟按剩余导航里程 / 日均 500km 折算；详情打开时后端按最新点位重算
UPDATE shipping_task
   SET remaining_minutes = CASE id
     WHEN 7 THEN 2880 WHEN 8 THEN 72 WHEN 12 THEN 43 WHEN 13 THEN 23 END
 WHERE id IN (7, 8, 12, 13);

-- 已到达/已完结：延期时间由文末统一按「实际到达 − 预测到达」补算，任务 9 为晚点样例、任务 10 为准点样例

-- ---------------------------------------------------------------------
-- 4. 任务车辆明细（一车一单：每个任务仅 1 台车，head.plan_freight 即该车计划运费）
-- ---------------------------------------------------------------------
INSERT INTO shipping_task_vehicle
(task_id, task_no, vin, order_no, report_no, plan_freight, actual_freight, ship_location, vehicle_model, engine_config, cabin_type, create_name, create_time) VALUES
(1,'FY202610190001','LZXBCGH48P1D20001','SO-2610-0101','BD-2610-0101',8500.00,NULL,'合肥市包河区上海路88号','星辰重卡H9','潍柴WP13H','高顶双卧','CRM 系统','2026-10-19 09:12:00'),
(2,'FY202610190002','LZXBCGH48P1D20002','SO-2610-0102','BD-2610-0102',8800.00,NULL,'合肥市包河区上海路88号','星辰重卡H7','康明斯X13','平顶排半','CRM 系统','2026-10-19 09:30:00'),
(3,'FY202610190003','LZXBCGH48P1D20004','SO-2610-0104','BD-2610-0104',9200.00,NULL,'合肥市包河区上海路88号','星辰重卡H9','潍柴WP13H','高顶双卧','CRM 系统','2026-10-19 10:05:00'),
(4,'FY202610180001','LZXBCGH48P1D20005','SO-2610-0105','BD-2610-0105',8500.00,NULL,'合肥市包河区上海路88号','星辰重卡E5','特百佳TPW','豪华高顶','CRM 系统','2026-10-18 08:30:00'),
(5,'FY202610180002','LZXBCGH48P1D20006','SO-2610-0106','BD-2610-0106',9800.00,NULL,'合肥市包河区上海路88号','星辰重卡H9','潍柴WP13H','高顶双卧','CRM 系统','2026-10-18 09:00:00'),
(6,'FY202610170001','LZXBCGH48P1D20007','SO-2610-0107','BD-2610-0107',7800.00,NULL,'合肥市包河区上海路88号','星辰重卡H7','康明斯X13','平顶排半','CRM 系统','2026-10-17 09:00:00'),
(7,'FY202610160001','LZXBCGH48P1D20008','SO-2610-0108','BD-2610-0108',11500.00,NULL,'合肥市包河区上海路88号','星辰重卡H9','康明斯X13','高顶双卧','CRM 系统','2026-10-16 08:40:00'),
(8,'FY202610150001','LZXBCGH48P1D20009','SO-2610-0109','BD-2610-0109',8600.00,NULL,'合肥市包河区上海路88号','星辰重卡H9','潍柴WP13H','高顶双卧','CRM 系统','2026-10-15 10:00:00'),
(9,'FY202610140001','LZXBCGH48P1D20010','SO-2610-0110','BD-2610-0110',9600.00,9600.00,'合肥市包河区上海路88号','星辰重卡H7','玉柴YCK11','平顶排半','CRM 系统','2026-10-14 09:00:00'),
(10,'FY202610130001','LZXBCGH48P1D20011','SO-2610-0111','BD-2610-0111',9800.00,9800.00,'合肥市包河区上海路88号','星辰重卡H9','潍柴WP13H','高顶双卧','CRM 系统','2026-10-13 10:00:00'),
(11,'FY202610120001','LZXBCGH48P1D20012','SO-2610-0112','BD-2610-0112',13500.00,NULL,'合肥市包河区上海路88号','星辰重卡H7','玉柴YCK11','平顶排半','CRM 系统','2026-10-12 08:00:00'),
(12,'FY202610200001','LZXBCGH48P1D20013','SO-2610-0113','BD-2610-0113',8900.00,NULL,'合肥市包河区上海路88号','星辰重卡H9','潍柴WP13H','高顶双卧','CRM 系统','2026-10-20 09:10:00'),
(13,'FY202610200002','LZXBCGH48P1D20014','SO-2610-0114','BD-2610-0114',8900.00,NULL,'合肥市包河区上海路88号','星辰重卡H7','康明斯X13','平顶排半','CRM 系统','2026-10-20 09:10:00');

-- ---------------------------------------------------------------------
-- 5. 派单/改派/取消派单记录
-- ---------------------------------------------------------------------
INSERT INTO dispatch_record (task_id, task_no, action, carrier_id, driver_id, batch_no, dispatch_person, dispatch_time, cancel_reason, remark, create_name, create_time) VALUES
(4,'FY202610180001','DISPATCH',1,NULL,'PD202610180001','系统管理员','2026-10-18 09:00:00',NULL,'早班集中批量派单','系统管理员','2026-10-18 09:00:00'),
(5,'FY202610180002','DISPATCH',1,NULL,'PD202610180001','系统管理员','2026-10-18 09:00:00',NULL,'早班集中批量派单','系统管理员','2026-10-18 09:00:00'),
(6,'FY202610170001','DISPATCH',1,NULL,NULL,'系统管理员','2026-10-17 09:00:00',NULL,'首轮派单给狮桥','系统管理员','2026-10-17 09:00:00'),
(6,'FY202610170001','REASSIGN',2,NULL,NULL,'系统管理员','2026-10-17 10:30:00',NULL,'原承运商运力不足，改派安捷整车','系统管理员','2026-10-17 10:30:00'),
(7,'FY202610160001','DISPATCH',3,NULL,NULL,'系统管理员','2026-10-16 09:00:00',NULL,NULL,'系统管理员','2026-10-16 09:00:00'),
(8,'FY202610150001','DISPATCH',1,NULL,NULL,'系统管理员','2026-10-15 11:00:00',NULL,NULL,'系统管理员','2026-10-15 11:00:00'),
(9,'FY202610140001','DISPATCH',1,NULL,NULL,'系统管理员','2026-10-14 09:00:00',NULL,'首轮派单给狮桥','系统管理员','2026-10-14 09:00:00'),
(9,'FY202610140001','CANCEL_DISPATCH',1,NULL,NULL,'系统管理员','2026-10-14 10:00:00','承运商无法履约','车辆故障无法履约，取消后改派','系统管理员','2026-10-14 10:00:00'),
(9,'FY202610140001','DISPATCH',2,NULL,NULL,'系统管理员','2026-10-14 10:30:00',NULL,'取消后重新派单给安捷整车','系统管理员','2026-10-14 10:30:00'),
(10,'FY202610130001','DISPATCH',1,NULL,NULL,'系统管理员','2026-10-13 10:40:00',NULL,NULL,'系统管理员','2026-10-13 10:40:00'),
(12,'FY202610200001','DISPATCH',2,NULL,NULL,'系统管理员','2026-10-20 10:00:00',NULL,'一签多 VIN 演示任务','系统管理员','2026-10-20 10:00:00'),
(13,'FY202610200002','DISPATCH',2,NULL,NULL,'系统管理员','2026-10-20 10:00:00',NULL,'一签多 VIN 演示任务','系统管理员','2026-10-20 10:00:00');

-- ---------------------------------------------------------------------
-- 6. 任务状态流转日志（from_status 初始为 NULL，与种子任务状态链一致）
--    提车/到达/完结节点携带 photos（JSON 数组）：提车 4 张、到达 2 张、完结 2 张
-- ---------------------------------------------------------------------
INSERT INTO task_status_log (task_id, task_no, from_status, to_status, source, operator, remark, photos, create_name, create_time) VALUES
-- 任务1-3 待派单
(1,'FY202610190001',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-19 09:12:00'),
(2,'FY202610190002',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-19 09:30:00'),
(3,'FY202610190003',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-19 10:05:00'),
-- 任务4 已派单
(4,'FY202610180001',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-18 08:30:00'),
(4,'FY202610180001','WAIT_DISPATCH','DISPATCHED','STP','系统管理员','派单至承运商：狮桥物流股份有限公司',NULL,'系统管理员','2026-10-18 09:00:00'),
-- 任务5 承运商已接单
(5,'FY202610180002',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-18 09:00:00'),
(5,'FY202610180002','WAIT_DISPATCH','DISPATCHED','STP','系统管理员','批量派单至承运商：狮桥物流股份有限公司',NULL,'系统管理员','2026-10-18 09:00:00'),
(5,'FY202610180002','DISPATCHED','CARRIER_ACCEPTED','SQ','狮桥物流','狮桥物流确认接单，分配司机：陈建国，计划提车 2026-10-19',NULL,'狮桥物流','2026-10-18 10:30:00'),
-- 任务6 已提车（含改派留痕）
(6,'FY202610170001',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-17 09:00:00'),
(6,'FY202610170001','WAIT_DISPATCH','DISPATCHED','STP','系统管理员','派单至承运商：狮桥物流股份有限公司',NULL,'系统管理员','2026-10-17 09:00:00'),
(6,'FY202610170001','DISPATCHED','DISPATCHED','STP','系统管理员','改派：狮桥物流股份有限公司 → 安捷整车运输有限公司，原派单已同步狮桥取消',NULL,'系统管理员','2026-10-17 10:30:00'),
(6,'FY202610170001','DISPATCHED','CARRIER_ACCEPTED','SQ','狮桥物流','安捷整车确认接单，分配司机：王海涛，计划提车 2026-10-17',NULL,'狮桥物流','2026-10-17 11:00:00'),
(6,'FY202610170001','CARRIER_ACCEPTED','PICKED','SQ','狮桥物流','司机王海涛确认提车发运，提车照片已同步','["/static/uploads/demo/pickup-loading.jpg","/static/uploads/20261021/23d7e8a2-26f5-44be-a323-3bc7ce742d22.jpg","/static/uploads/20261021/b914d192-191e-43e5-97bc-c4685de98a76.jpg","/static/uploads/20261021/17679394-d326-495f-8ed9-786ebf3a381c.png"]','狮桥物流','2026-10-17 14:20:00'),
-- 任务7 已出库
(7,'FY202610160001',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-16 08:40:00'),
(7,'FY202610160001','WAIT_DISPATCH','DISPATCHED','STP','系统管理员','派单至承运商：中远冷链物流有限公司',NULL,'系统管理员','2026-10-16 09:00:00'),
(7,'FY202610160001','DISPATCHED','CARRIER_ACCEPTED','SQ','狮桥物流','中远冷链确认接单，分配司机：周德顺，计划提车 2026-10-16',NULL,'狮桥物流','2026-10-16 10:00:00'),
(7,'FY202610160001','CARRIER_ACCEPTED','PICKED','SQ','狮桥物流','司机周德顺确认提车发运，提车照片已同步','["/static/uploads/demo/pickup-loading.jpg","/static/uploads/20261022/552d3a37-93a6-4c67-a028-dd711021a069.jpg","/static/uploads/20261022/1d695a49-e65d-419d-be08-47f65bf9f394.jpg","/static/uploads/20261022/3b424a3a-7496-4423-ae9b-371cbfcb5b0a.jpg"]','狮桥物流','2026-10-16 14:20:00'),
(7,'FY202610160001','PICKED','OUTBOUND','WMS','WMS 系统','WMS出库回传，车辆已出库',NULL,'WMS 系统','2026-10-16 15:10:00'),
-- 任务8 在途
(8,'FY202610150001',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-15 10:00:00'),
(8,'FY202610150001','WAIT_DISPATCH','DISPATCHED','STP','系统管理员','派单至承运商：狮桥物流股份有限公司',NULL,'系统管理员','2026-10-15 11:00:00'),
(8,'FY202610150001','DISPATCHED','CARRIER_ACCEPTED','SQ','狮桥物流','狮桥物流确认接单，分配司机：马晓峰，计划提车 2026-10-15',NULL,'狮桥物流','2026-10-15 11:20:00'),
(8,'FY202610150001','CARRIER_ACCEPTED','PICKED','SQ','狮桥物流','司机马晓峰确认提车发运，提车照片已同步','["/static/uploads/demo/pickup-loading.jpg","/static/uploads/20261023/e66fca04-43f5-4b9d-b260-426e1a1c93f9.jpg","/static/uploads/20261023/60f33dc6-bc02-4f53-9e27-f8da6c0fc335.jpg","/static/uploads/20261023/04a4bbbe-cc58-47d7-ad8b-c00c700fcf3c.jpg"]','狮桥物流','2026-10-15 15:32:00'),
(8,'FY202610150001','PICKED','OUTBOUND','WMS','WMS 系统','WMS出库回传，车辆已出库',NULL,'WMS 系统','2026-10-15 16:10:00'),
(8,'FY202610150001','OUTBOUND','IN_TRANSIT','SQ','狮桥物流','首次位置回传：巢湖市 G5011芜合高速，时速 58km/h',NULL,'狮桥物流','2026-10-15 16:30:00'),
-- 任务9 已到达（含取消派单后重新派单留痕）
(9,'FY202610140001',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-14 09:00:00'),
(9,'FY202610140001','WAIT_DISPATCH','DISPATCHED','STP','系统管理员','派单至承运商：狮桥物流股份有限公司',NULL,'系统管理员','2026-10-14 09:00:00'),
(9,'FY202610140001','DISPATCHED','WAIT_DISPATCH','STP','系统管理员','取消派单：承运商无法履约——车辆故障无法履约',NULL,'系统管理员','2026-10-14 10:00:00'),
(9,'FY202610140001','WAIT_DISPATCH','DISPATCHED','STP','系统管理员','派单至承运商：安捷整车运输有限公司',NULL,'系统管理员','2026-10-14 10:30:00'),
(9,'FY202610140001','DISPATCHED','CARRIER_ACCEPTED','SQ','狮桥物流','安捷整车确认接单，分配司机：王海涛，计划提车 2026-10-14',NULL,'狮桥物流','2026-10-14 11:00:00'),
(9,'FY202610140001','CARRIER_ACCEPTED','PICKED','SQ','狮桥物流','司机王海涛确认提车发运，提车照片已同步','["/static/uploads/demo/pickup-loading.jpg","/static/uploads/20261021/40956c2e-3c0f-4bc1-96d7-74dd0e5c3feb.png","/static/uploads/20261022/62a1c141-7363-4e73-88ef-1bb8d9d9ba39.jpg","/static/uploads/20261023/e4569100-563d-45d8-990c-6d56ba74b674.jpg"]','狮桥物流','2026-10-14 14:05:00'),
(9,'FY202610140001','PICKED','OUTBOUND','WMS','WMS 系统','WMS出库回传，车辆已出库',NULL,'WMS 系统','2026-10-14 14:50:00'),
(9,'FY202610140001','OUTBOUND','IN_TRANSIT','SQ','狮桥物流','首次位置回传：淮南市 S12滁新高速，时速 62km/h',NULL,'狮桥物流','2026-10-14 15:10:00'),
(9,'FY202610140001','IN_TRANSIT','ARRIVED','SQ','狮桥物流','司机王海涛确认到达，实际运费 9600.00 元，实际里程 648.60 公里，异常费用 0.00 元','["/static/uploads/demo/arrive-destination.jpg","/static/uploads/demo/arrive-dashboard.jpg"]','狮桥物流','2026-10-18 10:30:00'),
-- 任务10 已完结
(10,'FY202610130001',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-13 10:00:00'),
(10,'FY202610130001','WAIT_DISPATCH','DISPATCHED','STP','系统管理员','派单至承运商：狮桥物流股份有限公司',NULL,'系统管理员','2026-10-13 10:40:00'),
(10,'FY202610130001','DISPATCHED','CARRIER_ACCEPTED','SQ','狮桥物流','狮桥物流确认接单，分配司机：陈建国，计划提车 2026-10-13',NULL,'狮桥物流','2026-10-13 11:10:00'),
(10,'FY202610130001','CARRIER_ACCEPTED','PICKED','SQ','狮桥物流','司机陈建国确认提车发运，提车照片已同步','["/static/uploads/demo/pickup-loading.jpg","/static/uploads/20261022/8f0de4a0-0a01-47eb-9abc-fc86ca38f3e0.jpg","/static/uploads/20261023/71711e6b-a1b8-45ed-bad6-2b97b42e5ca6.jpg","/static/uploads/20261021/23d7e8a2-26f5-44be-a323-3bc7ce742d22.jpg"]','狮桥物流','2026-10-13 14:20:00'),
(10,'FY202610130001','PICKED','OUTBOUND','WMS','WMS 系统','WMS出库回传，车辆已出库',NULL,'WMS 系统','2026-10-13 15:00:00'),
(10,'FY202610130001','OUTBOUND','IN_TRANSIT','SQ','狮桥物流','首次位置回传：六安市 G40沪陕高速，时速 65km/h',NULL,'狮桥物流','2026-10-13 15:30:00'),
(10,'FY202610130001','IN_TRANSIT','ARRIVED','SQ','狮桥物流','司机陈建国确认到达，实际运费 9800.00 元，实际里程 631.40 公里，异常费用 0.00 元，已生成运费结算单 YF202610130001','["/static/uploads/demo/arrive-destination.jpg","/static/uploads/demo/arrive-dashboard.jpg"]','狮桥物流','2026-10-14 09:30:00'),
(10,'FY202610130001','ARRIVED','FINISHED','SQ','狮桥物流','司机与客户完成交接，运单完结','["/static/uploads/demo/finish-handover.jpg","/static/uploads/demo/finish-paperwork.jpg"]','狮桥物流','2026-10-14 16:30:00'),
-- 任务11 在途取消
(11,'FY202610120001',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-12 08:00:00'),
(11,'FY202610120001','WAIT_DISPATCH','DISPATCHED','STP','系统管理员','派单至承运商：狮桥物流股份有限公司',NULL,'系统管理员','2026-10-12 09:30:00'),
(11,'FY202610120001','DISPATCHED','CARRIER_ACCEPTED','SQ','狮桥物流','狮桥物流确认接单，分配司机：陈建国，计划提车 2026-10-12',NULL,'狮桥物流','2026-10-12 10:00:00'),
(11,'FY202610120001','CARRIER_ACCEPTED','PICKED','SQ','狮桥物流','司机陈建国确认提车发运，提车照片已同步','["/static/uploads/demo/pickup-loading.jpg","/static/uploads/20261022/afcadc04-7aaf-481f-81b3-76671ed8fac2.jpg","/static/uploads/20261023/74a4cb1b-7a8e-44dc-8622-5d577942144d.jpg","/static/uploads/20261021/b914d192-191e-43e5-97bc-c4685de98a76.jpg"]','狮桥物流','2026-10-12 10:10:00'),
(11,'FY202610120001','PICKED','OUTBOUND','WMS','WMS 系统','WMS出库回传，车辆已出库',NULL,'WMS 系统','2026-10-12 10:15:00'),
(11,'FY202610120001','OUTBOUND','IN_TRANSIT','SQ','狮桥物流','司机陈建国确认提车发运，首次位置回传：合肥市 G3京台高速，时速 60km/h',NULL,'狮桥物流','2026-10-12 10:30:00'),
(11,'FY202610120001','IN_TRANSIT','CANCELLED','CRM','CRM 系统','CRM同步取消：在途取消，客户改自提，关联电子签已置为已过期/已废弃',NULL,'CRM 系统','2026-10-12 11:00:00'),
-- 任务12 在途（一签多 VIN）
(12,'FY202610200001',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-20 09:10:00'),
(12,'FY202610200001','WAIT_DISPATCH','DISPATCHED','STP','系统管理员','派单至承运商：安捷整车运输有限公司',NULL,'系统管理员','2026-10-20 10:00:00'),
(12,'FY202610200001','DISPATCHED','CARRIER_ACCEPTED','SQ','狮桥物流','安捷整车确认接单，分配司机：王海涛，计划提车 2026-10-20',NULL,'狮桥物流','2026-10-20 10:30:00'),
(12,'FY202610200001','CARRIER_ACCEPTED','PICKED','SQ','狮桥物流','司机王海涛确认提车发运，提车照片已同步','["/static/uploads/demo/pickup-loading.jpg","/static/uploads/20261022/1d695a49-e65d-419d-be08-47f65bf9f394.jpg","/static/uploads/20261023/3104b7a0-f546-4df9-961d-d339334cea96.jpg","/static/uploads/20261021/17679394-d326-495f-8ed9-786ebf3a381c.png"]','狮桥物流','2026-10-20 11:00:00'),
(12,'FY202610200001','PICKED','OUTBOUND','WMS','WMS 系统','WMS出库回传，车辆已出库',NULL,'WMS 系统','2026-10-20 14:40:00'),
(12,'FY202610200001','OUTBOUND','IN_TRANSIT','SQ','狮桥物流','司机王海涛确认提车发运，首次位置回传：合肥市 G3京台高速，时速 62km/h',NULL,'狮桥物流','2026-10-20 15:05:00'),
-- 任务13 在途（一签多 VIN）
(13,'FY202610200002',NULL,'WAIT_DISPATCH','CRM','CRM 系统','接收CRM发运申请，生成待派单任务',NULL,'CRM 系统','2026-10-20 09:10:00'),
(13,'FY202610200002','WAIT_DISPATCH','DISPATCHED','STP','系统管理员','派单至承运商：安捷整车运输有限公司',NULL,'系统管理员','2026-10-20 10:00:00'),
(13,'FY202610200002','DISPATCHED','CARRIER_ACCEPTED','SQ','狮桥物流','安捷整车确认接单，分配司机：王海涛，计划提车 2026-10-20',NULL,'狮桥物流','2026-10-20 10:30:00'),
(13,'FY202610200002','CARRIER_ACCEPTED','PICKED','SQ','狮桥物流','司机王海涛确认提车发运，提车照片已同步','["/static/uploads/demo/pickup-loading.jpg","/static/uploads/20261022/3b424a3a-7496-4423-ae9b-371cbfcb5b0a.jpg","/static/uploads/20261023/eef4985b-3667-4ed9-a496-3d85e4e5d689.jpg","/static/uploads/20261021/40956c2e-3c0f-4bc1-96d7-74dd0e5c3feb.png"]','狮桥物流','2026-10-20 11:00:00'),
(13,'FY202610200002','PICKED','OUTBOUND','WMS','WMS 系统','WMS出库回传，车辆已出库',NULL,'WMS 系统','2026-10-20 14:40:00'),
(13,'FY202610200002','OUTBOUND','IN_TRANSIT','SQ','狮桥物流','司机王海涛确认提车发运，首次位置回传：合肥市 G3京台高速，时速 60km/h',NULL,'狮桥物流','2026-10-20 15:05:00');

UPDATE task_status_log l
 JOIN shipping_task t ON t.id = l.task_id
   SET l.remark = CONCAT(l.remark, '，承运单号 ', t.transport_no,
                         '，预计到达 ', DATE_FORMAT(t.estimated_arrive_time, '%Y-%m-%d %H:%i:%s'))
 WHERE l.to_status = 'CARRIER_ACCEPTED'
   AND t.transport_no IS NOT NULL
   AND t.estimated_arrive_time IS NOT NULL
   AND l.remark NOT LIKE '%承运单号%';

-- ---------------------------------------------------------------------
-- 7. 在途轨迹（狮桥每小时回传；transport_no = SQ+yyyyMMdd+任务id补零4位）
-- ---------------------------------------------------------------------
INSERT INTO transport_track (task_id, task_no, transport_no, longitude, latitude, location_desc, speed, report_time, create_name, create_time) VALUES
(8,'FY202610150001','SQ202610150008',117.870000,31.600000,'巢湖市 G5011芜合高速',58.00,'2026-10-15 16:30:00','狮桥物流','2026-10-15 16:30:00'),
(8,'FY202610150001','SQ202610150008',118.850000,31.950000,'南京市江宁区 G42沪蓉高速',65.00,'2026-10-15 17:30:00','狮桥物流','2026-10-15 17:30:00'),
(8,'FY202610150001','SQ202610150008',119.950000,31.780000,'常州市 G42沪蓉高速',70.00,'2026-10-15 18:30:00','狮桥物流','2026-10-15 18:30:00'),
(8,'FY202610150001','SQ202610150008',120.300000,31.570000,'无锡市 G42沪蓉高速',72.00,'2026-10-15 19:30:00','狮桥物流','2026-10-15 19:30:00'),
-- 以下 4 条刻意拉大上报间隔（>1 小时），用于演示运输监控「异常记录」按时间展示多条超时未上报
(8,'FY202610150001','SQ202610150008',120.585000,31.299000,'苏州市 G2京沪高速',55.00,'2026-10-15 21:00:00','狮桥物流','2026-10-15 21:00:00'),
(8,'FY202610150001','SQ202610150008',120.981000,31.386000,'昆山市 G2京沪高速',48.00,'2026-10-15 23:30:00','狮桥物流','2026-10-15 23:30:00'),
(8,'FY202610150001','SQ202610150008',121.108000,31.452000,'太仓市 G15沈海高速',42.00,'2026-10-16 01:30:00','狮桥物流','2026-10-16 01:30:00'),
(8,'FY202610150001','SQ202610150008',121.265000,31.375000,'上海市嘉定区 G15沈海高速',38.00,'2026-10-16 03:00:00','狮桥物流','2026-10-16 03:00:00'),
(8,'FY202610150001','SQ202610150008',121.150000,31.290000,'上海市嘉定区安亭镇',35.00,DATE_SUB(NOW(), INTERVAL 15 MINUTE),'狮桥物流',DATE_SUB(NOW(), INTERVAL 15 MINUTE)),
(9,'FY202610140001','SQ202610140009',116.850000,32.630000,'淮南市 S12滁新高速',62.00,'2026-10-14 15:10:00','狮桥物流','2026-10-14 15:10:00'),
(9,'FY202610140001','SQ202610140009',117.390000,32.920000,'蚌埠市 G3京台高速',64.00,'2026-10-14 16:10:00','狮桥物流','2026-10-14 16:10:00'),
(9,'FY202610140001','SQ202610140009',117.236000,36.758000,'济南市历城区郭店街道临港路1号',0.00,'2026-10-18 10:30:00','狮桥物流','2026-10-18 10:30:00'),
(10,'FY202610130001','SQ202610130010',115.850000,31.850000,'六安市 G40沪陕高速',65.00,'2026-10-13 15:30:00','狮桥物流','2026-10-13 15:30:00'),
(10,'FY202610130001','SQ202610130010',114.130000,30.660000,'武汉市东西湖区金北一路特1号',0.00,'2026-10-14 09:30:00','狮桥物流','2026-10-14 09:30:00'),
(11,'FY202610120001','SQ202610120011',117.320000,31.780000,'合肥市 G3京台高速',60.00,'2026-10-12 10:30:00','狮桥物流','2026-10-12 10:30:00'),
(12,'FY202610200001','SQ202610200012',117.320000,31.780000,'合肥市 G3京台高速',62.00,'2026-10-20 15:05:00','狮桥物流','2026-10-20 15:05:00'),
(12,'FY202610200001','SQ202610200012',113.700000,34.700000,'郑州市二七区京广快速路',36.00,DATE_SUB(NOW(), INTERVAL 10 MINUTE),'狮桥物流',DATE_SUB(NOW(), INTERVAL 10 MINUTE)),
(13,'FY202610200002','SQ202610200013',117.320000,31.780000,'合肥市 G3京台高速',60.00,'2026-10-20 15:05:00','狮桥物流','2026-10-20 15:05:00'),
(13,'FY202610200002','SQ202610200013',113.710000,34.710000,'郑州市管城回族区经开第十七大街',32.00,DATE_SUB(NOW(), INTERVAL 5 MINUTE),'狮桥物流',DATE_SUB(NOW(), INTERVAL 5 MINUTE));

-- ---------------------------------------------------------------------
-- 8. 运费结算单（YF202610140001 待对账；YF202610130001 已对账且含调整记录）
-- ---------------------------------------------------------------------
INSERT INTO freight_bill
(freight_no, task_id, task_no, carrier_id, driver_id, start_location, end_location, mileage, plan_freight, actual_freight, finish_time, reconcile_status, reconcile_time, reconciler, create_name, create_time) VALUES
('YF202610140001',9,'FY202610140001',2,3,'合肥市','济南市',640.00,9600.00,9600.00,NULL,0,NULL,NULL,'狮桥物流','2026-10-18 10:30:00'),
('YF202610130001',10,'FY202610130001',1,1,'合肥市','武汉市',620.00,9800.00,9200.00,'2026-10-14 16:30:00',1,'2026-10-15 09:00:00','系统管理员','狮桥物流','2026-10-14 09:30:00');

UPDATE freight_bill f
 JOIN shipping_task t ON t.id = f.task_id
   SET f.actual_mileage = t.actual_mileage,
       f.actual_start_address = t.actual_start_address,
       f.actual_end_address = t.actual_end_address,
       f.exception_fee = t.exception_fee,
       f.exception_desc = t.exception_desc
 WHERE t.actual_mileage IS NOT NULL;

-- 运费调整记录（结算侧修改运费，每次修改一条）
INSERT INTO freight_adjust_log (freight_bill_id, freight_no, before_freight, after_freight, adjust_reason, operator, create_name, create_time) VALUES
(2,'YF202610130001',9800.00,9200.00,'司机少走高速路段，运费按实际路线调整','系统管理员','系统管理员','2026-10-14 10:20:00');

-- ---------------------------------------------------------------------
-- 9. 电子签台账（签署状态为 CRM 原文全量透传）
--    存在时机口径：物流交接单于承运商提车（在途）后由 CRM 同步；客户交接单于司机到达后由 CRM 同步；
--    任务取消时活跃明细联动置已过期/已废弃；更换电子签时旧活跃明细置已过期/已废弃。
--    ES202610200001 一签双 VIN 按 VIN 拆两行明细；任务 8 演示更换（ES202610190001 已被 ES202610150001 更换）。
-- ---------------------------------------------------------------------
INSERT INTO esign_record
(esign_id, task_id, task_no, vin, apply_no, sign_type, trigger_node, sign_party, initiate_time, sign_status, sign_time, create_name, create_time) VALUES
-- 任务 12/13 在途：一签双 VIN，物流交接单待物流签署
('ES202610200001',12,'FY202610200001','LZXBCGH48P1D20013','APPLY-20261020-001','物流电子签','承运商提车后在途','安捷整车运输有限公司','2026-10-20 15:10:00','深向-物流:已完成签署','2026-10-20 16:00:00','CRM 系统','2026-10-20 15:10:00'),
('ES202610200001',13,'FY202610200002','LZXBCGH48P1D20014','APPLY-20261020-001','物流电子签','承运商提车后在途','安捷整车运输有限公司','2026-10-20 15:10:00','深向-物流:已完成签署','2026-11-09 17:32:08','CRM 系统','2026-10-20 15:10:00'),
-- 任务 8 在途：物流交接单更换演示（旧签已更换，当前签待物流签署）
('ES202610190001',8,'FY202610150001','LZXBCGH48P1D20009','APPLY-20261015-001','物流电子签','承运商提车后在途','狮桥物流股份有限公司','2026-10-15 15:40:00','已过期/已废弃',NULL,'CRM 系统','2026-10-15 15:40:00'),
('ES202610150001',8,'FY202610150001','LZXBCGH48P1D20009','APPLY-20261015-001','物流电子签','承运商提车后在途','狮桥物流股份有限公司','2026-10-15 16:00:00','深向-物流:待物流签署',NULL,'CRM 系统','2026-10-15 16:00:00'),
-- 任务 9 已到达：物流交接单提车后已完成签署；客户交接单到达后待客户签署
('ES202610140001',9,'FY202610140001','LZXBCGH48P1D20010','APPLY-20261014-001','物流电子签','承运商提车后在途','安捷整车运输有限公司','2026-10-14 14:10:00','深向-物流:已完成签署','2026-10-14 20:00:00','CRM 系统','2026-10-14 14:10:00'),
('ES202610140002',9,'FY202610140001','LZXBCGH48P1D20010','APPLY-20261014-001','客户电子签','司机到达交付地','安捷整车、客户','2026-10-18 10:35:00','已完成签署','2026-11-10 09:30:00','CRM 系统','2026-10-18 10:35:00'),
-- 任务 10 已完结：物流交接单与客户交接单均已完成签署
('ES202610130001',10,'FY202610130001','LZXBCGH48P1D20011','APPLY-20261013-001','物流电子签','承运商提车后在途','狮桥物流股份有限公司','2026-10-13 14:25:00','深向-物流:已完成签署','2026-10-13 20:00:00','CRM 系统','2026-10-13 14:25:00'),
('ES202610130002',10,'FY202610130001','LZXBCGH48P1D20011','APPLY-20261013-001','客户电子签','司机到达交付地','狮桥物流、客户','2026-10-14 09:40:00','已完成签署','2026-10-14 16:20:00','CRM 系统','2026-10-14 09:40:00'),
-- 任务 11 在途取消：物流交接单随任务取消联动置已过期/已废弃
('ES202610120001',11,'FY202610120001','LZXBCGH48P1D20012','APPLY-20261012-001','物流电子签','承运商提车后在途','狮桥物流股份有限公司','2026-10-12 10:35:00','已过期/已废弃',NULL,'CRM 系统','2026-10-12 10:35:00');

-- 目标签主记录与分步时间、签署方信息对齐。
UPDATE esign_record
SET logistics_sign_time = '2026-11-09 17:32:08',
    customer_sign_time = '2026-11-10 09:30:00',
    party_consignor = '深向',
    party_carrier = '安捷整车运输有限公司',
    party_customer = '济南明湖汽车贸易有限公司',
    update_name = '数据修复'
WHERE esign_id = 'ES202610140002' AND vin = 'LZXBCGH48P1D20010';

UPDATE esign_record
SET logistics_sign_time = '2026-10-20 16:00:00',
    party_consignor = '深向', party_carrier = '安捷整车运输有限公司', update_name = '数据修复'
WHERE esign_id = 'ES202610200001' AND vin = 'LZXBCGH48P1D20013';
UPDATE esign_record
SET logistics_sign_time = '2026-11-09 17:32:08',
    party_consignor = '深向', party_carrier = '安捷整车运输有限公司', update_name = '数据修复'
WHERE esign_id = 'ES202610200001' AND vin = 'LZXBCGH48P1D20014';

-- 四条异常演示明细：物流签 ID 过期、物流签拒签、客户签 ID 过期、客户签拒签。
INSERT INTO esign_record
  (esign_id, task_id, task_no, vin, apply_no, sign_type, trigger_node, sign_party,
   party_consignor, party_carrier, party_customer, initiate_time, sign_status,
   sign_time, logistics_sign_time, customer_sign_time, create_name, create_time, update_name)
SELECT 'ES202611230101', 14, 'FY20261123101', 'LDEMO202611230001', 'DEMO-TRACK-APPLY-20261123-101',
       '物流电子签', '电子签 ID 过期', '狮桥物流股份有限公司', '深向', '狮桥物流股份有限公司', NULL,
       '2026-11-23 10:00:00', '已过期/已废弃', NULL, NULL, NULL, 'CRM 系统', '2026-11-23 10:00:00', 'CRM 系统'
WHERE NOT EXISTS (SELECT 1 FROM esign_record WHERE esign_id = 'ES202611230101' AND vin = 'LDEMO202611230001');
INSERT INTO esign_record
  (esign_id, task_id, task_no, vin, apply_no, sign_type, trigger_node, sign_party,
   party_consignor, party_carrier, party_customer, initiate_time, sign_status,
   sign_time, logistics_sign_time, customer_sign_time, create_name, create_time, update_name)
SELECT 'ES202611230102', 15, 'FY20261123102', 'LDEMO202611230002', 'DEMO-TRACK-APPLY-20261123-102',
       '物流电子签', '物流拒签', '狮桥物流股份有限公司', '深向', '狮桥物流股份有限公司', NULL,
       '2026-11-23 11:00:00', '已过期/已废弃', NULL, NULL, NULL, 'CRM 系统', '2026-11-23 11:00:00', 'CRM 系统'
WHERE NOT EXISTS (SELECT 1 FROM esign_record WHERE esign_id = 'ES202611230102' AND vin = 'LDEMO202611230002');
INSERT INTO esign_record
  (esign_id, task_id, task_no, vin, apply_no, sign_type, trigger_node, sign_party,
   party_consignor, party_carrier, party_customer, initiate_time, sign_status,
   sign_time, logistics_sign_time, customer_sign_time, create_name, create_time, update_name)
SELECT 'ES202610200002', 12, 'FY202610200001', 'LZXBCGH48P1D20013', 'APPLY-20261020-001',
       '客户电子签', '电子签 ID 过期', '安捷整车、客户', '深向', '安捷整车运输有限公司', '郑州中昊汽车贸易有限公司',
       '2026-10-20 16:10:00', '已过期/已废弃', NULL, '2026-10-20 17:00:00', NULL, 'CRM 系统', '2026-10-20 16:10:00', 'CRM 系统'
WHERE NOT EXISTS (SELECT 1 FROM esign_record WHERE esign_id = 'ES202610200002' AND vin = 'LZXBCGH48P1D20013');
INSERT INTO esign_record
  (esign_id, task_id, task_no, vin, apply_no, sign_type, trigger_node, sign_party,
   party_consignor, party_carrier, party_customer, initiate_time, sign_status,
   sign_time, logistics_sign_time, customer_sign_time, create_name, create_time, update_name)
SELECT 'ES202611090001', 13, 'FY202610200002', 'LZXBCGH48P1D20014', 'APPLY-20261020-001',
       '客户电子签', '客户拒签', '安捷整车、客户', '深向', '安捷整车运输有限公司', '郑州中昊汽车贸易有限公司',
       '2026-11-09 18:00:00', '已过期/已废弃', NULL, '2026-11-09 19:00:00', NULL, 'CRM 系统', '2026-11-09 18:00:00', 'CRM 系统'
WHERE NOT EXISTS (SELECT 1 FROM esign_record WHERE esign_id = 'ES202611090001' AND vin = 'LZXBCGH48P1D20014');

-- 目标签与物流前置签的完整流转。
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e JOIN (
  SELECT '深向-物流-客户:待物流签署' AS sign_status, '2026-10-15 18:45:00' AS event_time
  UNION ALL SELECT '深向-物流-客户:待客户签署', '2026-11-09 17:32:08'
  UNION ALL SELECT '已完成签署', '2026-11-10 09:30:00'
) steps
WHERE e.esign_id = 'ES202610140002' AND e.vin = 'LZXBCGH48P1D20010'
  AND NOT EXISTS (SELECT 1 FROM esign_flow f WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status);
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e JOIN (
  SELECT '深向-物流:待物流签署' AS sign_status, '2026-10-20 15:10:00' AS event_time
  UNION ALL SELECT '深向-物流:已完成签署', '2026-10-20 16:00:00'
) steps
WHERE e.esign_id = 'ES202610200001' AND e.vin = 'LZXBCGH48P1D20013'
  AND NOT EXISTS (SELECT 1 FROM esign_flow f WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status);
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e JOIN (
  SELECT '深向-物流:待物流签署' AS sign_status, '2026-10-20 15:10:00' AS event_time
  UNION ALL SELECT '深向-物流:已完成签署', '2026-11-09 17:32:08'
) steps
WHERE e.esign_id = 'ES202610200001' AND e.vin = 'LZXBCGH48P1D20014'
  AND NOT EXISTS (SELECT 1 FROM esign_flow f WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status);

-- 异常签的完整流转：待签署步骤不省略，最后统一为已过期/已废弃（PRD 状态集无已取消）。
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e JOIN (
  SELECT '深向-物流:待物流签署' AS sign_status, '2026-11-23 10:00:00' AS event_time
  UNION ALL SELECT '已过期/已废弃', '2026-11-23 18:00:00'
) steps
WHERE e.esign_id = 'ES202611230101' AND e.vin = 'LDEMO202611230001'
  AND NOT EXISTS (SELECT 1 FROM esign_flow f WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status);
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e JOIN (
  SELECT '深向-物流:待物流签署' AS sign_status, '2026-11-23 11:00:00' AS event_time
  UNION ALL SELECT '已过期/已废弃', '2026-11-23 12:00:00'
) steps
WHERE e.esign_id = 'ES202611230102' AND e.vin = 'LDEMO202611230002'
  AND NOT EXISTS (SELECT 1 FROM esign_flow f WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status);
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e JOIN (
  SELECT '深向-物流-客户:待物流签署' AS sign_status, '2026-10-20 16:10:00' AS event_time
  UNION ALL SELECT '深向-物流-客户:待客户签署', '2026-10-20 17:00:00'
  UNION ALL SELECT '已过期/已废弃', '2026-10-21 09:00:00'
) steps
WHERE e.esign_id = 'ES202610200002' AND e.vin = 'LZXBCGH48P1D20013'
  AND NOT EXISTS (SELECT 1 FROM esign_flow f WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status);
INSERT INTO esign_flow (vin, esign_id, esign_record_id, sign_status, event_time)
SELECT e.vin, e.esign_id, e.id, steps.sign_status, steps.event_time
FROM esign_record e JOIN (
  SELECT '深向-物流-客户:待物流签署' AS sign_status, '2026-11-09 18:00:00' AS event_time
  UNION ALL SELECT '深向-物流-客户:待客户签署', '2026-11-09 19:00:00'
  UNION ALL SELECT '已过期/已废弃', '2026-11-10 09:00:00'
) steps
WHERE e.esign_id = 'ES202611090001' AND e.vin = 'LZXBCGH48P1D20014'
  AND NOT EXISTS (SELECT 1 FROM esign_flow f WHERE f.esign_record_id = e.id AND f.esign_id = e.esign_id AND f.vin = e.vin AND f.sign_status = steps.sign_status);

-- ---------------------------------------------------------------------
-- 10. 单据序列号（对齐已占用号段；FY/YF/PD 按日重置，CAR 全局）
-- ---------------------------------------------------------------------
INSERT INTO sys_sequences (seq_key, seq_val, create_name) VALUES
('CAR', 3, '系统管理员'),
('FY:20261012', 1, 'CRM 系统'),
('FY:20261013', 1, 'CRM 系统'),
('FY:20261014', 1, 'CRM 系统'),
('FY:20261015', 1, 'CRM 系统'),
('FY:20261016', 1, 'CRM 系统'),
('FY:20261017', 1, 'CRM 系统'),
('FY:20261018', 2, 'CRM 系统'),
('FY:20261019', 3, 'CRM 系统'),
('FY:20261020', 2, 'CRM 系统'),
('YF:20261013', 1, '狮桥物流'),
('YF:20261014', 1, '狮桥物流'),
('PD:20261018', 1, '系统管理员');

-- 预测到达、延期：与 backend/src/services/taskEstimate.js 同一公式。预计剩余分钟由后端按导航里程补写。
UPDATE shipping_task
   SET predicted_arrive_time = CAST(DATE_FORMAT(
         DATE_ADD(create_time, INTERVAL ((CASE
           WHEN pickup_area LIKE '%合肥%' AND delivery_area LIKE '%临沂%' THEN 24
           ELSE 48 END + mileage / 500 * 24) * 3600) SECOND),
         '%Y-%m-%d %H:%i:00') AS DATETIME)
 WHERE deleted = 0 AND mileage IS NOT NULL AND mileage > 0 AND predicted_arrive_time IS NULL;

UPDATE shipping_task
   SET delay_minutes = TIMESTAMPDIFF(MINUTE, predicted_arrive_time, arrive_time)
 WHERE deleted = 0
   AND predicted_arrive_time IS NOT NULL
   AND arrive_time IS NOT NULL
   AND TIMESTAMPDIFF(MINUTE, predicted_arrive_time, arrive_time) > 0
   AND delay_minutes IS NULL;
