/**
 * 按现有准点规则汇总当前任务，不另写一套阈值。
 * 在途只含已出库、在途；到达考核只含已到达、已完结。
 */
const { query } = require('../db');
const { shanghaiNowText, timelinessSql } = require('./taskEstimate');

function num(value) {
  return Number(value) || 0;
}

function rateText(onTime, arrived) {
  if (!arrived) return null;
  return `${((onTime / arrived) * 100).toFixed(1)}%`;
}

async function timelinessSnapshot() {
  const code = timelinessSql(shanghaiNowText());
  const [row] = await query(
    `SELECT
        SUM(t.status IN ('OUTBOUND','IN_TRANSIT')) AS transit_total,
        SUM(t.status IN ('OUTBOUND','IN_TRANSIT') AND (${code}) = 'PUNCTUAL') AS transit_punctual,
        SUM(t.status IN ('OUTBOUND','IN_TRANSIT') AND (${code}) = 'WITHIN_GRACE') AS transit_late,
        SUM(t.status IN ('OUTBOUND','IN_TRANSIT') AND (${code}) = 'OVER_GRACE') AS transit_over,
        SUM(t.status IN ('ARRIVED','FINISHED')) AS arrived_total,
        SUM(t.status IN ('ARRIVED','FINISHED') AND (${code}) = 'PUNCTUAL') AS arrived_punctual,
        SUM(t.status IN ('ARRIVED','FINISHED') AND (${code}) = 'WITHIN_GRACE') AS arrived_late,
        SUM(t.status IN ('ARRIVED','FINISHED') AND (${code}) = 'OVER_GRACE') AS arrived_over
       FROM shipping_task t
      WHERE t.deleted = 0`,
  );
  const arrived = num(row?.arrived_total);
  const punctual = num(row?.arrived_punctual);
  return {
    transit: {
      total: num(row?.transit_total),
      punctual: num(row?.transit_punctual),
      within_grace: num(row?.transit_late),
      over_grace: num(row?.transit_over),
    },
    arrived: {
      total: arrived,
      punctual,
      within_grace: num(row?.arrived_late),
      over_grace: num(row?.arrived_over),
      on_time_rate: rateText(punctual, arrived),
    },
  };
}

module.exports = { timelinessSnapshot };
