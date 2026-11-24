const { errParam } = require('../helpers');
const { calculateActualMileage, reverseGeocode } = require('./amapRoute');

function validCoordinate(value, min, max) {
  if (value === undefined || value === null || value === '') return false;
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max;
}

function isValidLongitude(value) {
  return validCoordinate(value, -180, 180);
}

function isValidLatitude(value) {
  return validCoordinate(value, -90, 90);
}

function payableFreight(actualFreight, exceptionFee) {
  return (Number(actualFreight || 0) + Number(exceptionFee || 0)).toFixed(2);
}

function validateArrivalActuals(input, requireLocation = false) {
  const { longitude, latitude, exceptionFee, exceptionDesc } = input || {};
  const hasLongitude = longitude !== undefined && longitude !== null && longitude !== '';
  const hasLatitude = latitude !== undefined && latitude !== null && latitude !== '';
  if ((requireLocation || hasLongitude || hasLatitude) && (!isValidLongitude(longitude) || !isValidLatitude(latitude))) {
    throw errParam('到达经度、纬度必填且必须合法');
  }

  const rawFee = exceptionFee === undefined || exceptionFee === null || exceptionFee === '' ? 0 : exceptionFee;
  const feeText = String(rawFee).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(feeText)) throw errParam('异常费用必须为大于或等于 0 的数字，最多两位小数');
  const fee = Number(feeText);
  if (!Number.isFinite(fee) || fee < 0) throw errParam('异常费用不能小于 0');
  const desc = String(exceptionDesc || '').trim();
  if (desc.length > 500) throw errParam('异常描述不能超过 500 字');
  if (fee > 0 && !desc) throw errParam('异常费用大于 0 时异常描述必填');

  return {
    longitude: hasLongitude ? Number(longitude) : null,
    latitude: hasLatitude ? Number(latitude) : null,
    exceptionFee: fee.toFixed(2),
    exceptionDesc: desc || null,
  };
}

async function buildArrivalActuals(task, input, requireLocation = false) {
  const validated = validateArrivalActuals(input, requireLocation);
  const locationText = String(input?.locationDesc || '').trim();
  if (locationText.length > 255) throw errParam('到达位置描述不能超过 255 字');
  const hasCoordinate = validated.longitude !== null && validated.latitude !== null;
  // 有坐标就必须有与之匹配的地址：地址缺失时按坐标逆地理补齐，
  // 避免出现「里程按坐标算、地址却回退交付地」的张冠李戴
  let actualEndAddress = locationText;
  if (!actualEndAddress && hasCoordinate) {
    actualEndAddress = await reverseGeocode(validated.longitude, validated.latitude);
  }
  if (!actualEndAddress) {
    actualEndAddress = hasCoordinate
      ? `${validated.longitude.toFixed(6)}, ${validated.latitude.toFixed(6)}`
      : task.delivery_address || task.delivery_area || null;
  }
  const calculated = hasCoordinate
    ? await calculateActualMileage(task, validated.longitude, validated.latitude)
    : null;
  return {
    ...validated,
    actualMileage: calculated?.mileage ?? null,
    actualStartAddress: calculated?.startAddress || task.pickup_address || task.ship_location || null,
    actualStartLongitude: calculated?.startCoordinate?.[0]
      ?? (isValidLongitude(task.start_longitude) ? Number(task.start_longitude) : null),
    actualStartLatitude: calculated?.startCoordinate?.[1]
      ?? (isValidLatitude(task.start_latitude) ? Number(task.start_latitude) : null),
    actualEndAddress,
    actualEndLongitude: validated.longitude,
    actualEndLatitude: validated.latitude,
  };
}

module.exports = {
  isValidLongitude,
  isValidLatitude,
  payableFreight,
  validateArrivalActuals,
  buildArrivalActuals,
};
