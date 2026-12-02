-- 发运任务增加 CRM 计划运费字段：保存 CRM 下发的原始计划运费，不随起终点编辑/派单重算而覆盖。
-- 预计运费仍取 plan_freight：CRM 未传时按里程×默认阶梯单价计算；编辑起终点后按新里程重算。
-- 在已选择目标数据库后执行；可重复执行。

DROP PROCEDURE IF EXISTS stp_migrate_20261202_task_crm_plan_freight;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261202_task_crm_plan_freight()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'shipping_task' AND COLUMN_NAME = 'crm_plan_freight'
  ) THEN
    ALTER TABLE `shipping_task`
      ADD COLUMN `crm_plan_freight` DECIMAL(12,2) DEFAULT NULL COMMENT 'CRM计划运费,CRM发运申请下发的原始值,不随起终点编辑与派单重算覆盖' AFTER `plan_freight`;
  END IF;

  -- 历史数据按当前计划运费回填（已派单任务若被重算过，CRM 原值不可考，按现值近似）。
  UPDATE shipping_task
     SET crm_plan_freight = plan_freight
   WHERE crm_plan_freight IS NULL
     AND plan_freight IS NOT NULL;
END$$
DELIMITER ;

CALL stp_migrate_20261202_task_crm_plan_freight();
DROP PROCEDURE IF EXISTS stp_migrate_20261202_task_crm_plan_freight;
