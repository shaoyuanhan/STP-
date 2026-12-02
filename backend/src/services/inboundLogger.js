/**
 * 入站调用日志：记录上游系统（CRM／狮桥／WMS）调用 STP 接口的成功与失败。
 * 与外呼调用记录（outbound_retry_record，STP 作为发起方）方向相反：
 * 入站调用由上游发起、报文属上游，重试责任在上游侧，STP 只记录、不重试。
 *
 * 实现：包装 res.json（本项目全部响应统一走 res.json），响应时异步落库，
 * 日志写入失败不影响响应返回。未登记的接口路径不记录。
 */
const { query } = require('../db');

const MAX_BODY_LENGTH = 8000;

const ENDPOINT_META = [
  { match: /^\/(crm\/)?shipping-tasks\/receive$/, biz_type: 'TASK_RECEIVE', api_name: '发运任务下发', source: 'CRM' },
  { match: /^\/trial-tasks\/receive$/, biz_type: 'TASK_RECEIVE', api_name: '试用车任务下发', source: 'CRM' },
  { match: /^\/(crm\/)?shipping-tasks\/cancel-check$/, biz_type: 'TASK_CANCEL_CHECK', api_name: '取消校验', source: 'CRM' },
  { match: /^\/(crm\/)?shipping-tasks\/cancel$/, biz_type: 'TASK_CANCEL', api_name: '发运任务取消', source: 'CRM' },
  { match: /^\/(crm\/)?esign\/sync$/, biz_type: 'ESIGN_SYNC', api_name: '电子签同步', source: 'CRM' },
  { match: /^\/(sq\/)?esign\/receipt-sync$/, biz_type: 'RECEIPT_SYNC', api_name: '回单同步', source: 'SHIQIAO' },
  { match: /^\/(sq\/)?drivers\/(sync|batch-sync)$/, biz_type: 'DRIVER_SYNC', api_name: '司机信息同步', source: 'SHIQIAO' },
  { match: /^\/(sq\/)?tracking\/report$/, biz_type: 'TRACKING_REPORT', api_name: '在途点位上报', source: 'SHIQIAO' },
  { match: /^\/(sq\/)?shipping-tasks\/accept$/, biz_type: 'TASK_ACCEPT', api_name: '承运商接单上报', source: 'SHIQIAO' },
  { match: /^\/(sq\/)?shipping-tasks\/cancel-accept$/, biz_type: 'TASK_CANCEL_ACCEPT', api_name: '承运商取消接单上报', source: 'SHIQIAO' },
  { match: /^\/(sq\/)?shipping-tasks\/pickup$/, biz_type: 'TASK_PICKUP', api_name: '提车上报', source: 'SHIQIAO' },
  { match: /^\/(sq\/)?shipping-tasks\/exception$/, biz_type: 'TASK_EXCEPTION', api_name: '运输异常上报', source: 'SHIQIAO' },
  { match: /^\/(sq\/)?shipping-tasks\/arrive$/, biz_type: 'DRIVER_ARRIVE', api_name: '司机到达上报', source: 'SHIQIAO' },
  { match: /^\/(sq\/)?shipping-tasks\/finish$/, biz_type: 'TASK_FINISH', api_name: '司机完结上报', source: 'SHIQIAO' },
  { match: /^\/wms\/outbound-status$/, biz_type: 'OUTBOUND_STATUS', api_name: '出库状态推送', source: 'WMS' },
];

function metaFor(path) {
  return ENDPOINT_META.find((item) => item.match.test(path));
}

function truncate(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return text && text.length > MAX_BODY_LENGTH ? `${text.slice(0, MAX_BODY_LENGTH)}…(截断)` : text;
}

// 报文中的任务单号／申请单号尽量抽取为业务单号，抽取不到留空（页面空显「—」）
function extractBizNo(params) {
  const no = String(params?.taskNo ?? params?.applyNo ?? params?.reportNo ?? '').trim();
  return no || null;
}

function extractErrorMessage(payload) {
  const message = payload?.message;
  return message ? String(message).slice(0, 500) : '处理失败';
}

function inboundLogMiddleware(req, res, next) {
  const startedAt = Date.now();
  const meta = metaFor(req.path);
  // 错误路径下响应由全局错误处理器发出，此时 req.url 已被 express 还原为完整路径，
  // 因此参数、路径、来源 IP 必须在中间件入口快照，响应时只读快照。
  const params = req.method === 'GET' ? req.query : req.body;
  const bizNo = extractBizNo(params);
  const requestBody = truncate(params);
  const apiPath = req.originalUrl ? req.originalUrl.split('?')[0] : req.path;
  const sourceIp = req.ip;
  const originalJson = res.json;
  res.json = function wrappedJson(payload) {
    const ok = payload && typeof payload === 'object' && payload.code === '00000';
    if (meta) {
      query(
        `INSERT INTO inbound_call_log
         (source_system, api_path, api_name, biz_type, biz_no, request_body, response_body,
          result_status, error_message, duration, source_ip)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [meta.source, apiPath, meta.api_name, meta.biz_type, bizNo,
         requestBody, truncate(payload), ok ? 'SUCCESS' : 'FAIL',
         ok ? null : extractErrorMessage(payload), Date.now() - startedAt, sourceIp]
      ).catch((err) => console.error('入站调用日志写入失败:', err.message));
    }
    return originalJson.call(this, payload);
  };
  next();
}

module.exports = { inboundLogMiddleware };
