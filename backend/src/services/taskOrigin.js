/**
 * 同一发运申请可以有不同起点，终点在申请内相同。
 * 一条任务仍然只有一台车、一个起点。
 */

function textOf(value) {
  return String(value ?? '').trim();
}

function firstText(...values) {
  for (const value of values) {
    const text = textOf(value);
    if (text) return text;
  }
  return null;
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** 车辆没写的起点信息回退到申请头。坐标优先用车辆自己带的。 */
function resolveVehicleOrigin(vehicle, header) {
  const row = vehicle && typeof vehicle === 'object' ? vehicle : {};
  const head = header && typeof header === 'object' ? header : {};
  const pickup = row.pickup && typeof row.pickup === 'object' ? row.pickup : {};
  const startLongitude = numberOrNull(
    pickup.startLongitude ?? pickup.start_longitude ?? row.startLongitude ?? row.start_longitude,
  );
  const startLatitude = numberOrNull(
    pickup.startLatitude ?? pickup.start_latitude ?? row.startLatitude ?? row.start_latitude,
  );
  return {
    pickupArea: firstText(pickup.area, pickup.pickupArea, row.pickupArea, row.pickup_area, head.pickupArea),
    pickupAddress: firstText(pickup.address, pickup.pickupAddress, row.pickupAddress, row.pickup_address, head.pickupAddress),
    pickupContact: firstText(pickup.contact, pickup.pickupContact, row.pickupContact, row.pickup_contact, head.pickupContact),
    pickupPhone: firstText(pickup.phone, pickup.pickupPhone, row.pickupPhone, row.pickup_phone, head.pickupPhone),
    factory: firstText(pickup.factory, row.factory, head.factory),
    storageLocation: firstText(
      pickup.storageLocation, pickup.storage_location,
      row.storageLocation, row.storage_location,
      head.storageLocation,
    ),
    shipLocation: firstText(
      row.shipLocation, row.ship_location, head.shipLocation,
      pickup.address, row.pickupAddress, head.pickupAddress,
    ),
    startLongitude: startLongitude ?? numberOrNull(head.startLongitude),
    startLatitude: startLatitude ?? numberOrNull(head.startLatitude),
  };
}

function normalizeArea(value) {
  return textOf(value).split(/[|｜/／>＞、]+/).map((part) => part.trim()).filter(Boolean).join('|');
}

function closeCoord(stored, incoming) {
  const left = numberOrNull(stored);
  const right = numberOrNull(incoming);
  if (left == null || right == null) return false;
  return Math.abs(left - right) < 0.0001;
}

/**
 * 起点是否变化。比较提车地区、详细地址；车辆这次带了坐标时再比较坐标。
 * 没带坐标不把「原来有坐标」当成变化，避免只重复下发地址时误报。
 */
function originChanged(stored, incoming) {
  const current = stored || {};
  const next = incoming || {};
  if (normalizeArea(current.pickup_area) !== normalizeArea(next.pickupArea)) return true;
  if (textOf(current.pickup_address) !== textOf(next.pickupAddress)) return true;
  if (next.startLongitude == null || next.startLatitude == null) return false;
  return !closeCoord(current.start_longitude, next.startLongitude)
    || !closeCoord(current.start_latitude, next.startLatitude);
}

/** 已有订单再次下发：起点没变就跳过；待派单且起点变了要反馈异常，不覆盖。其他状态也不覆盖。 */
function classifyRePush(existing, incoming) {
  if (!existing) return 'create';
  if (!originChanged(existing, incoming)) return 'skip';
  if (existing.status === 'WAIT_DISPATCH') return 'exception';
  return 'skip';
}

/**
 * 系统里程取值：
 * - preferUpstream=true（首次收单未改起终点）：上游计划里程有效则优先取上游，否则取 STP 导航里程；
 * - preferUpstream=false（改起终点重算）：STP 导航里程优先，算不出才回退计划里程。
 */
function chooseRouteMileage(drivenKm, plannedMileage, { preferUpstream = false } = {}) {
  const driven = numberOrNull(drivenKm);
  const planned = numberOrNull(plannedMileage);
  if (preferUpstream) {
    if (planned != null && planned > 0) return planned;
    if (driven != null && driven > 0) return driven;
    if (planned != null && planned >= 0) return planned;
    return null;
  }
  if (driven != null && driven > 0) return driven;
  if (planned != null && planned >= 0) return planned;
  return null;
}

/**
 * 批量派单不按起点拒绝。不同起点可以进同一承运商、同一批次。
 * 返回 null 表示可以派；非空是跳过原因。
 */
function batchDispatchSkipReason(task) {
  if (!task || task.status !== 'WAIT_DISPATCH') {
    const status = task?.status || '未知';
    return `当前状态不允许派单（${status}），仅「待派单」可派单`;
  }
  return null;
}

/** 改终点只同步同一申请号下、仍是待派单的其他任务。 */
function shouldSyncDestination(source, sibling) {
  if (!source?.apply_no || !sibling) return false;
  if (Number(sibling.id) === Number(source.id)) return false;
  if (textOf(sibling.apply_no) !== textOf(source.apply_no)) return false;
  if (sibling.status !== 'WAIT_DISPATCH') return false;
  if (Number(sibling.deleted) === 1) return false;
  return true;
}

module.exports = {
  resolveVehicleOrigin,
  originChanged,
  classifyRePush,
  chooseRouteMileage,
  batchDispatchSkipReason,
  shouldSyncDestination,
  normalizeArea,
};
