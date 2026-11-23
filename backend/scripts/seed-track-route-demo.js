const { pool, withTransaction } = require('../src/db');
const { planTrackRoute } = require('../src/services/trackRoute');

const MARK = 'DEMO_TRACK_ROUTE_20261123';
const pad = (value) => String(value).padStart(2, '0');
const fmt = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
const day = (date) => `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;

const scenarios = [
  {
    suffix: '101', customer: '路线样式演示客户一', vin: 'LDEMO202611230001',
    delivery: '江苏省南京市', address: '南京市江宁区诚信大道2111号', dest: [118.790, 32.060], mileage: 170,
    offsets: [30, 60, 120, 150], lastAgo: 10,
    points: [[117.600, 31.750], [117.950, 31.850], [118.300, 31.950], [118.450, 32.000]],
    places: ['合肥市肥东县', '巢湖市', '马鞍山市含山县', '南京市浦口区'],
  },
  {
    suffix: '102', customer: '路线样式演示客户二', vin: 'LDEMO202611230002',
    delivery: '湖北省武汉市', address: '武汉市东西湖区金北一路特1号', dest: [114.310, 30.590], mileage: 390,
    offsets: [75, 105, 135, 165], lastAgo: 15,
    points: [[117.050, 31.650], [116.750, 31.400], [116.450, 31.200], [116.200, 31.000]],
    places: ['六安市金安区', '六安市霍山县', '安庆市岳西县', '黄冈市英山县'],
  },
  {
    suffix: '103', customer: '路线样式演示客户三', vin: 'LDEMO202611230003',
    delivery: '浙江省杭州市', address: '杭州市萧山区鸿宁路1899号', dest: [120.170, 30.250], mileage: 410,
    offsets: [20, 50, 170, 200], lastAgo: 15,
    points: [[117.550, 31.650], [117.900, 31.450], [118.250, 31.100], [118.650, 30.850]],
    places: ['合肥市肥东县', '巢湖市', '芜湖市湾沚区', '宣城市宣州区'],
  },
];

async function main() {
  const now = new Date();
  const trackIds = [];
  const created = await withTransaction(async (conn) => {
    const [oldTasks] = await conn.query('SELECT id FROM shipping_task WHERE remark = ?', [MARK]);
    if (oldTasks.length) {
      const ids = oldTasks.map((row) => row.id);
      const placeholders = ids.map(() => '?').join(',');
      for (const table of ['transport_track', 'shipping_task_vehicle', 'task_status_log', 'dispatch_record', 'freight_bill']) {
        await conn.query(`DELETE FROM ${table} WHERE task_id IN (${placeholders})`, ids);
      }
      await conn.query(`DELETE FROM shipping_task WHERE id IN (${placeholders})`, ids);
    }

    const [[template]] = await conn.query("SELECT * FROM shipping_task WHERE task_no = 'FY202610150001'");
    const [[templateVehicle]] = await conn.query('SELECT * FROM shipping_task_vehicle WHERE task_id = ? AND deleted = 0 LIMIT 1', [template.id]);
    const output = [];
    for (let index = 0; index < scenarios.length; index++) {
      const scenario = scenarios[index];
      const shipTime = new Date(now.getTime() - (scenario.offsets.at(-1) + scenario.lastAgo) * 60000);
      const task = { ...template };
      delete task.id;
      Object.assign(task, {
        task_no: `FY${day(now)}${scenario.suffix}`,
        order_no: `DEMO-TRACK-${day(now)}-${scenario.suffix}`,
        apply_no: `DEMO-TRACK-APPLY-${day(now)}-${scenario.suffix}`,
        transport_no: null,
        customer_name: scenario.customer,
        ship_location: '合肥市包河区上海路88号',
        start_longitude: 117.309600,
        start_latitude: 31.821200,
        delivery_area: scenario.delivery,
        delivery_address: scenario.address,
        end_longitude: scenario.dest[0],
        end_latitude: scenario.dest[1],
        mileage: scenario.mileage,
        route_mileage: scenario.mileage,
        status: 'IN_TRANSIT',
        ship_time: fmt(shipTime),
        outbound_date: fmt(new Date(shipTime.getTime() + 10 * 60000)),
        predicted_arrive_time: fmt(new Date(now.getTime() + 12 * 3600000)),
        remaining_minutes: null,
        arrive_time: null,
        finish_time: null,
        actual_freight: null,
        actual_mileage: null,
        actual_start_address: null,
        actual_start_longitude: null,
        actual_start_latitude: null,
        actual_end_address: null,
        actual_end_longitude: null,
        actual_end_latitude: null,
        exception_fee: 0,
        exception_desc: null,
        delay_minutes: null,
        remark: MARK,
        create_time: fmt(new Date(shipTime.getTime() - 3600000)),
        update_time: fmt(now),
        version: 1,
      });
      const [inserted] = await conn.query('INSERT INTO shipping_task SET ?', task);
      const taskId = inserted.insertId;
      const transportNo = `SQ${day(now)}${String(taskId).padStart(4, '0')}`;
      await conn.query('UPDATE shipping_task SET transport_no = ? WHERE id = ?', [transportNo, taskId]);

      const vehicle = { ...templateVehicle };
      delete vehicle.id;
      Object.assign(vehicle, {
        task_id: taskId,
        task_no: task.task_no,
        vin: scenario.vin,
        actual_freight: null,
        create_time: fmt(now),
        update_time: fmt(now),
      });
      await conn.query('INSERT INTO shipping_task_vehicle SET ?', vehicle);

      for (let pointIndex = 0; pointIndex < scenario.points.length; pointIndex++) {
        const point = scenario.points[pointIndex];
        const reportTime = fmt(new Date(shipTime.getTime() + scenario.offsets[pointIndex] * 60000));
        const [track] = await conn.query(
          `INSERT INTO transport_track
            (task_id, task_no, transport_no, longitude, latitude, location_desc, speed, report_time, create_name, update_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, '演示数据', '演示数据')`,
          [taskId, task.task_no, transportNo, point[0], point[1], scenario.places[pointIndex], 45, reportTime]
        );
        trackIds.push(track.insertId);
      }
      output.push({ taskId, taskNo: task.task_no, transportNo });
    }
    return output;
  });

  for (const trackId of trackIds) {
    try {
      await planTrackRoute(trackId);
    } catch (error) {
      console.error(`[演示轨迹路线] 上报点 ${trackId} 规划失败：${error.message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  console.log(JSON.stringify(created, null, 2));
  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
