/**
 * 平台内部操作日志（operation_log）：
 * 记录手工建单、编辑任务、编辑起终点、派单/改派/取消派单、计费标准变更等站内操作，
 * 与 outbound_retry_record（外呼）和 inbound_call_log（入站）合并为统一系统日志。
 */
const { query } = require('../db');

const MAX_BODY_LENGTH = 8000;
let tableReady = false;

async function ensureOperationLogTable() {
  if (tableReady) return;
  await query(`
    CREATE TABLE IF NOT EXISTS operation_log (
      id BIGINT NOT NULL AUTO_INCREMENT COMMENT '主键',
      biz_type VARCHAR(64) NOT NULL COMMENT '业务类型编码',
      biz_name VARCHAR(64) NOT NULL COMMENT '业务操作名称',
      biz_no VARCHAR(128) DEFAULT NULL COMMENT '业务单号(任务单号/批次号等)',
      operator VARCHAR(64) DEFAULT NULL COMMENT '操作人',
      request_body MEDIUMTEXT DEFAULT NULL COMMENT '请求参数/变更摘要JSON',
      response_body MEDIUMTEXT DEFAULT NULL COMMENT '返回结果JSON',
      result_status VARCHAR(16) NOT NULL DEFAULT 'SUCCESS' COMMENT '操作结果:SUCCESS-成功,FAIL-失败',
      error_message VARCHAR(500) DEFAULT NULL COMMENT '失败原因',
      duration INT DEFAULT NULL COMMENT '处理耗时,毫秒',
      source_ip VARCHAR(64) DEFAULT NULL COMMENT '来源IP',
      create_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '操作时间',
      deleted TINYINT NOT NULL DEFAULT 0 COMMENT '是否删除:0-未删除,1-已删除',
      PRIMARY KEY (id),
      KEY idx_ol_biz_no (biz_no),
      KEY idx_ol_biz_type (biz_type),
      KEY idx_ol_create_at (create_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='平台内部操作日志表'
  `);
  tableReady = true;
}

function sanitizeLogBody(value) {
  if (Array.isArray(value)) return value.map(sanitizeLogBody);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    /password|passwd|pwd|secret|token|authorization/i.test(key) ? '***' : sanitizeLogBody(item),
  ]));
}

function truncate(value) {
  if (value === undefined || value === null) return null;
  const text = typeof value === 'string' ? value : JSON.stringify(sanitizeLogBody(value));
  return text.length > MAX_BODY_LENGTH ? `${text.slice(0, MAX_BODY_LENGTH)}…(截断)` : text;
}

function cut(value, max) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  return text.length > max ? text.slice(0, max) : text;
}

/** 异步写入一条平台操作日志（失败仅打印警告，不影响主业务） */
async function writeOperationLog({
  bizType,
  bizName,
  bizNo = null,
  operator = '系统管理员',
  requestBody = null,
  responseBody = null,
  resultStatus = 'SUCCESS',
  errorMessage = null,
  duration = null,
  sourceIp = null,
}) {
  try {
    await ensureOperationLogTable();
    await query(
      `INSERT INTO operation_log
        (biz_type, biz_name, biz_no, operator, request_body, response_body, result_status, error_message, duration, source_ip)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        cut(bizType, 64) || 'UNKNOWN',
        cut(bizName, 64) || '平台操作',
        cut(bizNo, 128),
        cut(operator, 64),
        truncate(requestBody),
        truncate(responseBody),
        resultStatus === 'FAIL' ? 'FAIL' : 'SUCCESS',
        cut(errorMessage, 500),
        duration == null ? null : Math.max(0, Math.round(Number(duration))),
        cut(sourceIp, 64),
      ],
    );
  } catch (err) {
    console.error('平台操作日志写入失败:', err.message);
  }
}

/** Express 路由快捷记录 */
function logRequestOperation(req, options) {
  const duration = options.startedAt ? Date.now() - options.startedAt : null;
  return writeOperationLog({
    ...options,
    requestBody: options.requestBody !== undefined ? options.requestBody : req.body,
    duration,
    sourceIp: req.ip || null,
  });
}

module.exports = {
  ensureOperationLogTable,
  writeOperationLog,
  logRequestOperation,
};
