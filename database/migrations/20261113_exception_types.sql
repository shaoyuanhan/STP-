UPDATE transport_exception e
JOIN shipping_task t ON t.id = e.task_id
SET e.exception_type = CASE
  WHEN t.status = 'IN_TRANSIT' THEN '在途异常'
  WHEN t.status IN ('ARRIVED', 'FINISHED') THEN '签收异常'
  ELSE '发运前异常'
END
WHERE e.exception_type NOT IN ('发运前异常', '在途异常', '签收异常');

ALTER TABLE transport_exception
  MODIFY COLUMN exception_type VARCHAR(64) NOT NULL COMMENT '异常类型:发运前异常/在途异常/签收异常';
