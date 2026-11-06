-- 一个手机号一份司机档案。同承运商同名、同身份证可以因不同手机号各有一份。
-- 已有重复手机号先保留，新建和修改时由接口拒绝再占用。
ALTER TABLE `driver` DROP INDEX `uk_carrier_id_card`;
