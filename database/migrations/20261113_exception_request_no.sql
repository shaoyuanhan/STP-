DROP PROCEDURE IF EXISTS stp_migrate_20261113_exception_request_no;

DELIMITER $$
CREATE PROCEDURE stp_migrate_20261113_exception_request_no()
BEGIN
  DECLARE v_done INT DEFAULT 0;
  DECLARE v_id BIGINT UNSIGNED;
  DECLARE v_old_no VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
  DECLARE v_report_day VARCHAR(8) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
  DECLARE v_seq_key VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
  DECLARE v_seq INT;
  DECLARE cur CURSOR FOR
    SELECT id, report_no, DATE_FORMAT(report_time, '%Y%m%d')
      FROM transport_exception
     WHERE report_no REGEXP '^PDA-[0-9]+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND request_no IS NULL
     ORDER BY report_time, id;
  DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_done = 1;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transport_exception' AND COLUMN_NAME = 'request_no'
  ) THEN
    ALTER TABLE `transport_exception`
      ADD COLUMN `request_no` VARCHAR(64) DEFAULT NULL COMMENT '司机端请求编号,重复提交幂等键' AFTER `report_no`,
      ADD UNIQUE KEY `uk_exception_request_no` (`request_no`);
  END IF;

  OPEN cur;
  read_loop: LOOP
    FETCH cur INTO v_id, v_old_no, v_report_day;
    IF v_done = 1 THEN
      LEAVE read_loop;
    END IF;
    SET v_seq_key = CONCAT('YC:', v_report_day);
    INSERT INTO sys_sequences (seq_key, seq_val) VALUES (v_seq_key, 0)
      ON DUPLICATE KEY UPDATE seq_val = seq_val;
    UPDATE sys_sequences SET seq_val = LAST_INSERT_ID(seq_val + 1) WHERE seq_key = v_seq_key;
    SELECT LAST_INSERT_ID() INTO v_seq;
    UPDATE transport_exception
       SET request_no = v_old_no,
           report_no = CONCAT('YC', v_report_day, LPAD(v_seq, 4, '0'))
     WHERE id = v_id;
  END LOOP;
  CLOSE cur;
END$$
DELIMITER ;

CALL stp_migrate_20261113_exception_request_no();
DROP PROCEDURE IF EXISTS stp_migrate_20261113_exception_request_no;
