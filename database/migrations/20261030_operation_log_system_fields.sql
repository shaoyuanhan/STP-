ALTER TABLE sys_operation_log
  ADD COLUMN source_system VARCHAR(32) DEFAULT NULL COMMENT '来源系统' AFTER operation_desc,
  ADD COLUMN target_system VARCHAR(32) DEFAULT NULL COMMENT '接收系统' AFTER source_system,
  ADD COLUMN api_name VARCHAR(128) DEFAULT NULL COMMENT '接口中文名称' AFTER target_system;

UPDATE sys_operation_log
SET
  source_system = COALESCE(
    NULLIF(source_system, ''),
    CASE
      WHEN request_url LIKE '/api/external/wms/%' THEN 'WMS'
      WHEN request_url LIKE '/api/external/crm/%'
        OR request_url LIKE '/api/external/shipping-tasks/receive%'
        OR request_url = '/api/external/shipping-tasks/cancel'
        OR request_url = '/api/external/shipping-tasks/cancel-check'
        OR request_url = '/api/external/esign/sync'
        THEN 'CRM'
      WHEN request_url LIKE '/api/external/sq/%'
        OR request_url LIKE '/api/external/drivers/sync%'
        OR request_url LIKE '/api/external/drivers/batch-sync%'
        OR request_url LIKE '/api/external/tracking/report%'
        OR request_url = '/api/external/shipping-tasks/accept'
        OR request_url = '/api/external/shipping-tasks/cancel-accept'
        OR request_url = '/api/external/shipping-tasks/pickup'
        OR request_url = '/api/external/shipping-tasks/arrive'
        OR request_url = '/api/external/shipping-tasks/finish'
        OR request_url = '/api/external/esign/receipt-sync'
        OR request_url = '/api/external/esign/sign-status'
        THEN 'SHIQIAO'
      WHEN request_url LIKE '/api/external/%' THEN 'EXTERNAL'
      WHEN request_url LIKE '/api/portal/carrier/%' THEN 'CARRIER_PORTAL'
      WHEN request_url LIKE '/api/portal/driver/%' THEN 'DRIVER_APP'
      ELSE 'STP'
    END
  ),
  target_system = COALESCE(NULLIF(target_system, ''), 'STP'),
  api_name = COALESCE(NULLIF(api_name, ''), operation_desc, '系统操作');
