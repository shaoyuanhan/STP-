/**
 * 手工创建发运任务：一车一单，建单时只读库存并锁定 need_esign。
 */
const { withTransaction, nextSeq } = require('../db');
const {
  errParam, errDup, errBiz, cutStr, assertPhone, assertAmount,
} = require('../helpers');
const { geocodeAddress, drivingDistanceKm, fullAddress } = require('./amapRoute');
const { predictedArriveTime } = require('./taskEstimate');
const { checkWmsStock } = require('./wmsStock');
const { resolveVehicleOrigin } = require('./taskOrigin');
const { calcDefaultPlanFreight } = require('../freightCalc');

function text(value, max) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  return max ? cutStr(raw, max) : raw;
}

function optionalOrderNo(value) {
  const raw = String(value ?? '').trim();
  return raw || null;
}

function parseExpected(value) {
  if (value === undefined || value === null || value === '') return null;
  const raw = String(value).trim().replace('T', ' ');
  if (!/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(raw)) {
    throw errParam('客户预计提车时间格式不正确，应为 YYYY-MM-DD HH:mm:ss');
  }
  if (raw.length === 10) return `${raw} 00:00:00`;
  if (raw.length === 16) return `${raw}:00`;
  return raw;
}

function readSection(body, camel, snake) {
  return body?.[camel] && typeof body[camel] === 'object' ? body[camel] : (body?.[snake] || {});
}

function field(source, camel, snake) {
  if (!source || typeof source !== 'object') return undefined;
  if (source[camel] !== undefined) return source[camel];
  return source[snake];
}

async function createManualTasks(body, operatorName) {
  const b = body || {};
  const customerName = text(field(b, 'customerName', 'customer_name'), 128);
  if (!customerName) throw errParam('客户名称必填');
  const applyNo = text(field(b, 'applyNo', 'apply_no'), 64);
  const remark = text(field(b, 'remark', 'remark'), 500);
  if (field(b, 'remark', 'remark') && String(field(b, 'remark', 'remark')).trim().length > 500) {
    throw errParam('备注不能超过 500 字');
  }

  const pickup = readSection(b, 'pickup', 'pickup');
  const delivery = readSection(b, 'delivery', 'delivery');
  const pickupArea = text(field(pickup, 'pickupArea', 'area') ?? field(b, 'pickupArea', 'pickup_area'), 128);
  const pickupAddress = text(field(pickup, 'pickupAddress', 'address') ?? field(b, 'pickupAddress', 'pickup_address'), 255);
  const pickupContact = text(field(pickup, 'pickupContact', 'contact') ?? field(b, 'pickupContact', 'pickup_contact'), 64);
  const pickupPhone = assertPhone(
    field(pickup, 'pickupPhone', 'phone') ?? field(b, 'pickupPhone', 'pickup_phone'),
    { label: '提车联系电话' },
  );
  const deliveryArea = text(field(delivery, 'deliveryArea', 'area') ?? field(b, 'deliveryArea', 'delivery_area'), 128);
  const deliveryAddress = text(field(delivery, 'deliveryAddress', 'address') ?? field(b, 'deliveryAddress', 'delivery_address'), 255);
  const receiverName = text(field(delivery, 'receiverName', 'contact') ?? field(b, 'receiverName', 'receiver_name'), 64);
  const receiverPhone = assertPhone(
    field(delivery, 'receiverPhone', 'phone') ?? field(b, 'receiverPhone', 'receiver_phone'),
    { label: '接车人联系电话' },
  );
  if (!pickupArea) throw errParam('提车省市区必填');
  if (!pickupAddress) throw errParam('提车详细地址必填');
  if (!pickupContact) throw errParam('提车联系人必填');
  if (!deliveryArea) throw errParam('交付省市区必填');
  if (!deliveryAddress) throw errParam('交付详细地址必填');
  if (!receiverName) throw errParam('接车联系人必填');

  const vehicles = Array.isArray(b.vehicles) ? b.vehicles : [];
  if (vehicles.length < 1 || vehicles.length > 200) throw errParam('车辆明细须为 1 到 200 台');

  const normalized = vehicles.map((vehicle, index) => {
    const vin = String(field(vehicle, 'vin', 'vin') ?? '').trim().toUpperCase();
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) throw errParam(`第 ${index + 1} 台车 VIN 格式不正确，应为 17 位（不含 I/O/Q）`);
    const freightRaw = field(vehicle, 'planFreight', 'plan_freight');
    const planFreight = freightRaw === undefined || freightRaw === null || freightRaw === ''
      ? null
      : assertAmount(freightRaw, { label: `第 ${index + 1} 台车计划运费`, min: 0 });
    return {
      vin,
      orderNo: optionalOrderNo(field(vehicle, 'orderNo', 'order_no')),
      reportNo: text(field(vehicle, 'reportNo', 'report_no'), 64),
      vehicleModel: text(field(vehicle, 'vehicleModel', 'vehicle_model'), 64),
      engineConfig: text(field(vehicle, 'engineConfig', 'engine_config'), 64),
      cabinType: text(field(vehicle, 'cabinType', 'cabin_type'), 32),
      planFreight,
      shipLocation: text(field(vehicle, 'shipLocation', 'ship_location'), 128),
      pickup: vehicle.pickup && typeof vehicle.pickup === 'object' ? vehicle.pickup : undefined,
      pickupArea: field(vehicle, 'pickupArea', 'pickup_area'),
      pickupAddress: field(vehicle, 'pickupAddress', 'pickup_address'),
      pickupContact: field(vehicle, 'pickupContact', 'pickup_contact'),
      pickupPhone: field(vehicle, 'pickupPhone', 'pickup_phone'),
      factory: field(vehicle, 'factory', 'factory'),
      storageLocation: field(vehicle, 'storageLocation', 'storage_location'),
      startLongitude: field(vehicle, 'startLongitude', 'start_longitude'),
      startLatitude: field(vehicle, 'startLatitude', 'start_latitude'),
    };
  });
  const vinSet = new Set(normalized.map((item) => item.vin));
  if (vinSet.size !== normalized.length) throw errParam('本次 VIN 不能重复');
  const orderSet = normalized.map((item) => item.orderNo).filter(Boolean);
  if (new Set(orderSet).size !== orderSet.length) throw errParam('本次订单号不能重复');

  const salesPhone = assertPhone(field(b, 'salesPhone', 'sales_phone'), { label: '销售人员联系方式', required: false });
  const expected = parseExpected(field(b, 'customerExpectedPickupTime', 'customer_expected_pickup_time'));
  const factory = text(field(pickup, 'factory', 'factory') ?? field(b, 'factory', 'factory'), 128);
  const storageInput = text(field(pickup, 'storageLocation', 'storage_location') ?? field(b, 'storageLocation', 'storage_location'), 128);
  const shipLocationInput = text(field(pickup, 'shipLocation', 'ship_location') ?? field(b, 'shipLocation', 'ship_location'), 128);

  const stocks = await checkWmsStock(normalized.map((item) => item.vin));
  const stockByVin = new Map(stocks.map((item) => [item.vin, item]));

  const endAddress = fullAddress(deliveryArea, deliveryAddress);
  const end = await geocodeAddress(endAddress);
  const headerOrigin = {
    pickupArea,
    pickupAddress,
    pickupContact,
    pickupPhone,
    factory,
    storageLocation: storageInput,
    shipLocation: shipLocationInput,
  };
  const pointCache = new Map();
  async function locate(origin) {
    if (origin.startLongitude != null && origin.startLatitude != null) {
      return [origin.startLongitude, origin.startLatitude];
    }
    const key = `${origin.pickupArea || ''}|${origin.pickupAddress || ''}`;
    if (pointCache.has(key)) return pointCache.get(key);
    const point = await geocodeAddress(fullAddress(origin.pickupArea, origin.pickupAddress));
    pointCache.set(key, point);
    return point;
  }

  const region = text(field(b, 'region', 'region'), 64);
  const salesPerson = text(field(b, 'salesPerson', 'sales_person'), 64);
  const operator = operatorName || '系统管理员';

  return withTransaction(async (conn) => {
    const tasks = [];
    for (const vehicle of normalized) {
      const [active] = await conn.query(
        `SELECT t.task_no FROM shipping_task t
           JOIN shipping_task_vehicle v ON v.task_id = t.id AND v.deleted = 0
          WHERE v.vin = ? AND t.deleted = 0 AND t.status NOT IN ('CANCELLED', 'FINISHED')
          LIMIT 1 FOR UPDATE`,
        [vehicle.vin],
      );
      if (active.length) throw errDup(`VIN ${vehicle.vin} 已绑定未完结任务 ${active[0].task_no}`);
      if (vehicle.orderNo) {
        const [dup] = await conn.query(
          'SELECT task_no FROM shipping_task WHERE order_no = ? AND deleted = 0 LIMIT 1',
          [vehicle.orderNo],
        );
        if (dup.length) throw errDup(`订单号 ${vehicle.orderNo} 已存在任务 ${dup[0].task_no}`);
      }

      const stock = stockByVin.get(vehicle.vin);
      const needEsign = stock.stockStatus === 'IN_STOCK' ? 1 : 0;
      const origin = resolveVehicleOrigin(vehicle, headerOrigin);
      const vehiclePickupArea = text(origin.pickupArea, 128);
      const vehiclePickupAddress = text(origin.pickupAddress, 255);
      const vehiclePickupContact = text(origin.pickupContact, 64);
      const vehiclePickupPhone = assertPhone(origin.pickupPhone, { label: '提车联系电话' });
      if (!vehiclePickupArea) throw errParam(`VIN ${vehicle.vin} 的提车省市区必填`);
      if (!vehiclePickupAddress) throw errParam(`VIN ${vehicle.vin} 的提车详细地址必填`);
      if (!vehiclePickupContact) throw errParam(`VIN ${vehicle.vin} 的提车联系人必填`);
      const start = await locate(origin);
      if (!start) throw errBiz(`VIN ${vehicle.vin} 的提车地址无法解析，请检查省市区与详细地址后重试`);
      if (!end) throw errBiz('交付地址无法解析，请检查省市区与详细地址后重试');
      const drivenKm = start && end ? await drivingDistanceKm(start.join(','), end.join(',')) : null;
      if (drivenKm == null || !Number.isFinite(Number(drivenKm)) || Number(drivenKm) <= 0) {
        throw errBiz(`暂时无法根据 VIN ${vehicle.vin} 的起终点计算预计里程，请检查省市区与详细地址后重试`);
      }
      const km = Math.round(Number(drivenKm) * 10) / 10;
      // mileage 只留给 CRM 计划里程。手工单没有发运申请，导航结果只写入 route_mileage。
      // 未填计划运费时按导航里程×默认阶梯单价计算预计运费。
      const estimatedFreight = vehicle.planFreight ?? (await calcDefaultPlanFreight(km, conn))?.plan_freight ?? null;
      const shipLocation = text(origin.shipLocation, 128) || text(vehiclePickupAddress, 128);
      const storageLocation = text(origin.storageLocation, 128) || text(stock.storageLocation, 128);
      const taskFactory = text(origin.factory, 128) || text(stock.warehouseName, 128);
      const now = new Date();
      const predicted = predictedArriveTime(now, km, vehiclePickupArea, deliveryArea);
      const taskNo = await nextSeq('FY', conn);
      const policy = needEsign ? '提车时通知CRM创建电子签' : '无库存免创建电子签';

      const [inserted] = await conn.query(
        `INSERT INTO shipping_task
          (task_no, task_source, apply_no, order_no, customer_name, region, sales_person, sales_phone,
           delivery_area, delivery_address, receiver_name, receiver_phone, factory, storage_location,
           ship_method, pickup_area, pickup_address, pickup_contact, pickup_phone, ship_location,
           start_longitude, start_latitude, end_longitude, end_latitude, customer_expected_pickup_time,
           plan_freight, mileage, route_mileage, predicted_arrive_time, status, wms_stock_status,
           wms_stock_checked_at, need_esign, remark, create_name, update_name)
         VALUES (?, 'MANUAL', ?, ?, ?, ?, ?, ?,
                 ?, ?, ?, ?, ?, ?,
                 '送车', ?, ?, ?, ?, ?,
                 ?, ?, ?, ?, ?,
                 ?, ?, ?, ?, 'WAIT_DISPATCH', ?,
                 ?, ?, ?, ?, ?)`,
        [
          taskNo, applyNo, vehicle.orderNo, customerName, region, salesPerson, salesPhone,
          deliveryArea, deliveryAddress, receiverName, receiverPhone, taskFactory, storageLocation,
          vehiclePickupArea, vehiclePickupAddress, vehiclePickupContact, vehiclePickupPhone, shipLocation,
          start ? start[0] : null, start ? start[1] : null, end ? end[0] : null, end ? end[1] : null, expected,
          estimatedFreight, null, km, predicted, stock.stockStatus,
          stock.checkedAt, needEsign, remark, operator, operator,
        ],
      );
      const taskId = inserted.insertId;
      await conn.query(
        `INSERT INTO shipping_task_vehicle
          (task_id, task_no, vin, order_no, report_no, plan_freight, ship_location,
           vehicle_model, engine_config, cabin_type, create_name, update_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          taskId, taskNo, vehicle.vin, vehicle.orderNo, vehicle.reportNo, estimatedFreight, shipLocation,
          vehicle.vehicleModel, vehicle.engineConfig, vehicle.cabinType, operator, operator,
        ],
      );
      await conn.query(
        `INSERT INTO task_status_log
          (task_id, task_no, from_status, to_status, source, operator, remark, create_name, update_name)
         VALUES (?, ?, NULL, 'WAIT_DISPATCH', 'STP', ?, ?, ?, ?)`,
        [taskId, taskNo, operator, `手工创建发运任务，WMS库存 ${stock.stockStatus}，${policy}`, operator, operator],
      );
      tasks.push({
        task_id: taskId,
        task_no: taskNo,
        vin: vehicle.vin,
        order_no: vehicle.orderNo,
        status: 'WAIT_DISPATCH',
        wms_stock_status: stock.stockStatus,
        need_esign: needEsign,
        route_mileage: km,
        predicted_arrive_time: predicted,
        start_longitude: start ? start[0] : null,
        start_latitude: start ? start[1] : null,
        end_longitude: end ? end[0] : null,
        end_latitude: end ? end[1] : null,
      });
    }
    return { tasks };
  });
}

module.exports = { createManualTasks, parseExpected };
