/**
 * 外呼定时补偿任务（outbound_retry_record）
 * 周期扫描状态为「待重试」且下次重试时间已到的记录，自动按原报文重放外呼：
 * 成功转 SUCCESS，仍失败则重试次数加一并顺延下次重试时间（5 分钟），
 * 达到最大重试次数转 FAIL 终态。与管理页「重试」按钮共用同一执行逻辑；
 * 并发时通过原子认领互斥，手动重试抢先的记录自动跳过。
 */
const { query } = require('../db');
const { executeOutboundRetry } = require('./outboundRetry');

let timer = null;
let running = false;

const intervalMs = () => Number(process.env.OUTBOUND_RETRY_INTERVAL_MS) || 30 * 1000;

async function compensateOnce() {
  if (running) return { skipped: true, retried: 0 };
  running = true;
  try {
    const rows = await query(
      `SELECT * FROM outbound_retry_record
       WHERE deleted = 0 AND status = 'WAIT'
         AND next_retry_time IS NOT NULL AND next_retry_time <= NOW()
         AND retry_count < max_retry_count
       ORDER BY next_retry_time ASC
       LIMIT 20`
    );
    let retried = 0;
    let skipped = 0;
    for (const row of rows) {
      try {
        const result = await executeOutboundRetry(row, { id: null, name: '定时补偿' });
        if (result.claimed) retried += 1;
        else skipped += 1;
      } catch (error) {
        console.error(`[STP] 外呼定时补偿执行失败（id=${row.id}）`, error.message);
      }
    }
    return { retried, skipped, total: rows.length };
  } finally {
    running = false;
  }
}

/** 启动定时补偿（服务启动时调用） */
function startOutboundRetryJob() {
  if (timer) return;
  const run = () => {
    compensateOnce()
      .then((result) => {
        if (result.retried > 0) {
          const skipNote = result.skipped > 0 ? `，跳过 ${result.skipped} 条（已被手动重试抢先）` : '';
          console.log(`[STP] 外呼定时补偿完成：本轮自动重试 ${result.retried} 条${skipNote}`);
        }
      })
      .catch((error) => console.error('[STP] 外呼定时补偿扫描失败', error.message));
  };
  timer = setInterval(run, intervalMs());
  timer.unref();
  setTimeout(run, 3000).unref();
  console.log(`[STP] 外呼定时补偿已启用：每 ${Math.round(intervalMs() / 1000)} 秒扫描一次`);
}

module.exports = { startOutboundRetryJob, compensateOnce };
