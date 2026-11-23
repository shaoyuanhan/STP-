const { pool } = require('../src/db');
const { planTrackRoute } = require('../src/services/trackRoute');

async function main() {
  const [rows] = await pool.query(
    `SELECT id FROM transport_track
      WHERE deleted = 0 AND route_status IS NULL
      ORDER BY task_id, report_time, id`
  );
  const counts = { SUCCESS: 0, FAILED: 0, SKIPPED: 0, REJECTED: 0 };
  for (const row of rows) {
    try {
      const result = await planTrackRoute(row.id);
      if (result?.status in counts) counts[result.status] += 1;
    } catch (error) {
      console.error(`[轨迹路线补算] 上报点 ${row.id} 失败：${error.message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  console.log(`[轨迹路线补算] 共 ${rows.length} 段：${JSON.stringify(counts)}`);
  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
