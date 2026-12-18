/**
 * 发运任务时间：预测到达、预计剩余、延期。全部在后端计算并落库，供详情展示和报表使用。
 *
 * 预测到达 = 运单同步时间（create_time）+ 发车准备时长 + 里程 / 500 × 24 小时，秒归零。
 *   准备天数看这台车自己的提车市区：市级为合肥或临沂为 1 天，其他城市 2 天。
 *   初始预测优先用导航里程，没有导航里程时用 CRM 计划里程。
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

const DAILY_MILEAGE = 500;
/** 备车时长：2026-12-18 会议统一确认固定 48 小时（不再按地区区分） */
const PREPARATION_HOURS = 48;
const DEFAULT_PREPARATION_DAYS = 2;
const HEFEI_LINYI_PREPARATION_DAYS = 2;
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

/** 从提车省市区（如「安徽省|合肥市|包河区」或「安徽省合肥市」）中提取市级名称 */
function extractPickupCity(pickupArea) {
  const raw = String(pickupArea || '').trim();
  if (!raw) return '';
  const parts = raw.split(/[|/\\\s]+/).filter(Boolean);
  if (parts.length >= 3) return parts[1];
  if (parts.length === 2) {
    return /(?:省|自治区)$/.test(parts[0]) ? parts[1] : parts[0];
  }
  const withoutProvince = parts[0].replace(/^.+?(?:省|自治区)/, '');
  const cityMatch = withoutProvince.match(/^([^市区县旗]+?(?:市|自治州|地区|盟))/);
  if (cityMatch) return cityMatch[1];
  return withoutProvince;
}

function positiveKm(value) {
  const km = Number(value);
  if (!Number.isFinite(km) || km <= 0) return null;
  return km;
}

function resolvePreparationDays() {
  return DEFAULT_PREPARATION_DAYS;
}

/**
 * 派单起算时间（按本地/上海墙钟判定）：
 *   - 08:00:00 ～ 20:00:00：取派单时刻本身
 *   - 20:00:01 ～ 23:59:59：取次日 08:00:00
 *   - 00:00:00 ～ 07:59:59：取当日 08:00:00
 */
function resolveDispatchStartTime(dispatchTime) {
  const base = parseDate(dispatchTime);
  if (!base) return null;
  const start = new Date(base.getTime());
  const h = start.getHours();
  const m = start.getMinutes();
  const s = start.getSeconds();
  const ms = start.getMilliseconds();
  const after20 = h > 20 || (h === 20 && (m > 0 || s > 0 || ms > 0));
  if (after20) {
    start.setDate(start.getDate() + 1);
    start.setHours(8, 0, 0, 0);
  } else if (h < 8) {
    start.setHours(8, 0, 0, 0);
  }
  return start;
}

/** 向上取整到整点，格式 YYYY-MM-DD HH:00:00 */
function ceilToHour(date) {
  const rounded = new Date(date.getTime());
  if (rounded.getMinutes() > 0 || rounded.getSeconds() > 0 || rounded.getMilliseconds() > 0) {
    rounded.setHours(rounded.getHours() + 1);
  }
  rounded.setMinutes(0, 0, 0);
  return `${rounded.getFullYear()}-${pad(rounded.getMonth() + 1)}-${pad(rounded.getDate())} ${pad(rounded.getHours())}:00:00`;
}

/**
 * 预测到达时间（2026-12-18 v1.1 正式口径）：
 *   预测到达时间 = 起算时间 + 48小时 + (系统里程 ÷ 500) × 24小时，向上取整到整点（YYYY-MM-DD HH:00:00）。
 *   里程无效（空或 ≤ 0）或无有效派单时间返回 null。
 */
function predictedArriveTime(dispatchTime, mileage) {
  const start = resolveDispatchStartTime(dispatchTime);
  const km = positiveKm(mileage);
  if (!start || km == null) return null;
  const hours = PREPARATION_HOURS + (km / DAILY_MILEAGE) * 24;
  const arrival = new Date(start.getTime() + hours * 60 * 60 * 1000);
  return ceilToHour(arrival);
}

/**
 * 派单系统预计到达时间（与预测到达时间同公式，优先系统里程 routeMileage，缺省回退 mileage）。
 */
function systemEstimatedArriveTime(dispatchTime, mileage, routeMileage) {
  const km = positiveKm(routeMileage) ?? positiveKm(mileage);
  return predictedArriveTime(dispatchTime, km);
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

/** 预计剩余分钟（向上取整到整小时后折算为分钟存库）：向上取整(剩余公里 ÷ 500 × 24) × 60 */
function remainingMinutesFromKm(km) {
  if (km === null || km === undefined || km === '') return null;
  const distance = Number(km);
  if (!Number.isFinite(distance)) return null;
  if (distance <= 0) return 0;
  const hours = Math.ceil((distance / DAILY_MILEAGE) * 24);
  return Math.max(0, hours * 60);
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
    `SELECT id, status, task_source, remaining_minutes, outbound_date, ship_time, ship_location,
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
 * 对照预测到达，只在查询时计算，不落库。
 * 除已取消外全状态判定：已到达/已完结用实际到达，其余（含未起运）用当前时间。
 * 已取消、没有预测到达、已到达但没有到达时间：null。
 * 整分钟 ≤ 0 为准点，1 分钟到 24 小时为晚点，再晚为超时。
 */
function timelinessFromMinutes(minutes) {
  if (minutes === null) return null;
  if (minutes <= 0) return 'PUNCTUAL';
  if (minutes <= DELAY_GRACE_MINUTES) return 'WITHIN_GRACE';
  return 'OVER_GRACE';
}

function timelinessCode({ status, predictedArriveTime: predicted, arriveTime, now }) {
  if (!status || status === 'WAIT_DISPATCH' || status === 'CANCELLED') return null;
  if (!predicted) return null;

  if (status === 'ARRIVED' || status === 'FINISHED') {
    if (!arriveTime) return null;
    return timelinessFromMinutes(lateMinutes(arriveTime, predicted));
  }
  return timelinessFromMinutes(lateMinutes(now, predicted));
}

/** 与 timelinessCode 同一规则的 SQL。nowText 必须是本函数校验过的上海时间串。 */
function timelinessSql(nowText) {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(nowText)) {
    throw new Error('准点情况比较时间格式不正确');
  }
  const now = `'${nowText}'`;
  const grace = DELAY_GRACE_MINUTES;
  const compareTime = `CASE WHEN t.status IN ('ARRIVED','FINISHED') THEN t.arrive_time ELSE ${now} END`;
  return `CASE
    WHEN t.status IS NULL OR t.status IN ('WAIT_DISPATCH','CANCELLED') THEN NULL
    WHEN t.predicted_arrive_time IS NULL THEN NULL
    WHEN t.status IN ('ARRIVED','FINISHED') AND t.arrive_time IS NULL THEN NULL
    WHEN TIMESTAMPDIFF(MINUTE, t.predicted_arrive_time, ${compareTime}) <= 0 THEN 'PUNCTUAL'
    WHEN TIMESTAMPDIFF(MINUTE, t.predicted_arrive_time, ${compareTime}) <= ${grace} THEN 'WITHIN_GRACE'
    ELSE 'OVER_GRACE'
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
  DEFAULT_PREPARATION_DAYS,
  HEFEI_LINYI_PREPARATION_DAYS,
  DAILY_MILEAGE,
  resolvePreparationDays,
  systemEstimatedArriveTime,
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
