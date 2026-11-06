/**
 * 发运任务时间：预测到达、预计剩余、延期。全部在后端计算并落库，供详情展示和报表使用。
 *
 * 预测到达 = 运单同步时间（create_time）+ 24 小时 + 里程 / 500 × 24 小时，秒归零。
 *   任务创建时按当时的 CRM 里程写入，之后里程被到达回传覆盖也不再改，避免预测被实际里程改写。
 *
 * 预计剩余分钟 = 四舍五入(剩余导航公里 / 500 × 24 × 60)。
 *   剩余公里取最近上报点到终点的高德驾车距离；没有轨迹时，已出库则用出库点。
 *   已完结清空。高德暂时失败时不覆盖已保存的值。
 *
 * 延期分钟 = 实际到达时间 − 预测到达时间，只保留晚到至少 1 分钟的差。
 *   准时或提前视为未延期，不写（NULL）。
 */

const { query } = require('../db');
const { fetchRemainingKm } = require('./amapRoute');

const TRANSIT_START_HOURS = 24;
const DAILY_MILEAGE = 500;
/** 晚满 24 小时仍算晚点，下一分钟才是超时。与延期分钟同一套整分钟。 */
const DELAY_GRACE_MINUTES = 24 * 60;

const TIMELINESS_LABELS = {
  PUNCTUAL: '准点',
  WITHIN_GRACE: '晚点',
  OVER_GRACE: '超时',
};

function pad(n) {
  return String(n).padStart(2, '0');
}

function parseDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = String(value).trim();
  if (!text) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(text) ? text.replace(' ', 'T') : text;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 预测到达时间，格式 YYYY-MM-DD HH:mm:00；里程无效时返回 null */
function predictedArriveTime(createTime, mileage) {
  const base = parseDate(createTime);
  const km = Number(mileage);
  if (!base || !Number.isFinite(km) || km <= 0) return null;
  const hours = TRANSIT_START_HOURS + (km / DAILY_MILEAGE) * 24;
  const arrival = new Date(base.getTime() + hours * 60 * 60 * 1000);
  arrival.setSeconds(0, 0);
  return `${arrival.getFullYear()}-${pad(arrival.getMonth() + 1)}-${pad(arrival.getDate())} ${pad(arrival.getHours())}:${pad(arrival.getMinutes())}:00`;
}

/**
 * 延期分钟。实际到达不晚于预测到达（含相差不足 1 分钟）返回 null，未延期不记。
 */
function delayMinutes(arriveTime, predicted) {
  const arrive = parseDate(arriveTime);
  const pred = parseDate(predicted);
  if (!arrive || !pred) return null;
  const minutes = Math.floor((arrive.getTime() - pred.getTime()) / 60000);
  if (minutes <= 0) return null;
  return minutes;
}

/** 预计剩余分钟。没有公里数返回 null；0 公里记 0 分钟 */
function remainingMinutesFromKm(km) {
  if (km === null || km === undefined || km === '') return null;
  const distance = Number(km);
  if (!Number.isFinite(distance)) return null;
  return Math.max(0, Math.round((distance / DAILY_MILEAGE) * 24 * 60));
}

async function saveRemainingMinutes(taskId, minutes) {
  await query(
    'UPDATE shipping_task SET remaining_minutes = ?, update_time = update_time WHERE id = ? AND deleted = 0',
    [minutes, taskId],
  );
}

/**
 * 重算并保存预计剩余分钟。
 * lastTrack 传 null 表示没有轨迹；不传则自己查最近一条。
 * 返回应展示的分钟数（可能沿用旧值）。
 */
async function refreshRemainingMinutes(task, lastTrack) {
  if (!task?.id) return null;
  if (task.status === 'FINISHED') {
    if (task.remaining_minutes != null) await saveRemainingMinutes(task.id, null);
    return null;
  }

  let track = lastTrack;
  if (track === undefined) {
    const rows = await query(
      `SELECT longitude, latitude FROM transport_track
        WHERE task_id = ? AND deleted = 0
        ORDER BY report_time DESC, id DESC LIMIT 1`,
      [task.id],
    );
    track = rows[0] || null;
  }

  const result = await fetchRemainingKm({ ...task, lastTrack: track });
  if (!result.definitive) {
    return task.remaining_minutes == null ? null : Number(task.remaining_minutes);
  }

  const minutes = remainingMinutesFromKm(result.km);
  const current = task.remaining_minutes == null || task.remaining_minutes === ''
    ? null
    : Number(task.remaining_minutes);
  if (current !== minutes) await saveRemainingMinutes(task.id, minutes);
  return minutes;
}

async function refreshRemainingById(taskId) {
  const rows = await query(
    `SELECT id, status, remaining_minutes, outbound_date, ship_location,
            start_longitude, start_latitude, end_longitude, end_latitude,
            delivery_area, delivery_address
       FROM shipping_task WHERE id = ? AND deleted = 0`,
    [taskId],
  );
  if (!rows.length) return null;
  return refreshRemainingMinutes(rows[0]);
}

/** 上海墙钟，YYYY-MM-DD HH:mm:ss。本机时区即上海。 */
function shanghaiNowText(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 比较时刻晚于预测到达的整分钟。不足 1 分钟为 0，提前为负数。无法比较时 null。 */
function lateMinutes(compareTime, predicted) {
  const compare = parseDate(compareTime);
  const pred = parseDate(predicted);
  if (!compare || !pred) return null;
  return Math.floor((compare.getTime() - pred.getTime()) / 60000);
}

/**
 * 对照预测到达，只在查询时计算，不落库。在途和已到达用同一套三档。
 * 未起运、已取消、没有预测到达：null。
 * 已出库/在途用当前时间，已到达/已完结用实际到达。
 * 整分钟 ≤ 0 为准点，1 分钟到 24 小时为晚点，再晚为超时。
 */
function timelinessFromMinutes(minutes) {
  if (minutes === null) return null;
  if (minutes <= 0) return 'PUNCTUAL';
  if (minutes <= DELAY_GRACE_MINUTES) return 'WITHIN_GRACE';
  return 'OVER_GRACE';
}

function timelinessCode({ status, predictedArriveTime: predicted, arriveTime, now }) {
  if (!status || status === 'CANCELLED') return null;
  if (['WAIT_DISPATCH', 'DISPATCHED', 'CARRIER_ACCEPTED', 'PICKED'].includes(status)) return null;
  if (!predicted) return null;

  if (status === 'OUTBOUND' || status === 'IN_TRANSIT') {
    return timelinessFromMinutes(lateMinutes(now, predicted));
  }
  if (status === 'ARRIVED' || status === 'FINISHED') {
    if (!arriveTime) return null;
    return timelinessFromMinutes(lateMinutes(arriveTime, predicted));
  }
  return null;
}

/** 与 timelinessCode 同一规则的 SQL。nowText 必须是本函数校验过的上海时间串。 */
function timelinessSql(nowText) {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(nowText)) {
    throw new Error('准点情况比较时间格式不正确');
  }
  const now = `'${nowText}'`;
  const grace = DELAY_GRACE_MINUTES;
  return `CASE
    WHEN t.status IN ('WAIT_DISPATCH','DISPATCHED','CARRIER_ACCEPTED','PICKED','CANCELLED') THEN NULL
    WHEN t.predicted_arrive_time IS NULL THEN NULL
    WHEN t.status IN ('OUTBOUND','IN_TRANSIT') AND TIMESTAMPDIFF(MINUTE, t.predicted_arrive_time, ${now}) <= 0 THEN 'PUNCTUAL'
    WHEN t.status IN ('OUTBOUND','IN_TRANSIT') AND TIMESTAMPDIFF(MINUTE, t.predicted_arrive_time, ${now}) <= ${grace} THEN 'WITHIN_GRACE'
    WHEN t.status IN ('OUTBOUND','IN_TRANSIT') THEN 'OVER_GRACE'
    WHEN t.status IN ('ARRIVED','FINISHED') AND t.arrive_time IS NULL THEN NULL
    WHEN t.status IN ('ARRIVED','FINISHED') AND TIMESTAMPDIFF(MINUTE, t.predicted_arrive_time, t.arrive_time) <= 0 THEN 'PUNCTUAL'
    WHEN t.status IN ('ARRIVED','FINISHED') AND TIMESTAMPDIFF(MINUTE, t.predicted_arrive_time, t.arrive_time) <= ${grace} THEN 'WITHIN_GRACE'
    WHEN t.status IN ('ARRIVED','FINISHED') THEN 'OVER_GRACE'
    ELSE NULL
  END`;
}

/** 轨迹或出库之后补算剩余时间，失败不影响主流程 */
function scheduleRemainingRefresh(taskId) {
  if (!taskId) return;
  refreshRemainingById(taskId).catch((error) => {
    console.error(`[预计剩余时间] 任务 ${taskId} 刷新失败：${error.message}`);
  });
}

module.exports = {
  TRANSIT_START_HOURS,
  DAILY_MILEAGE,
  DELAY_GRACE_MINUTES,
  TIMELINESS_LABELS,
  predictedArriveTime,
  delayMinutes,
  remainingMinutesFromKm,
  shanghaiNowText,
  lateMinutes,
  timelinessCode,
  timelinessSql,
  refreshRemainingMinutes,
  refreshRemainingById,
  scheduleRemainingRefresh,
};
