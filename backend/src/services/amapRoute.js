/**
 * 高德 Web 服务：剩余导航里程
 *
 * 预计剩余时间要落库给报表用，所以驾车距离在服务端算。
 * Key 用环境变量 AMAP_KEY（Web 服务 Key，与前端 VITE_AMAP_KEY 同一类）。
 */

const KEY = () => String(process.env.AMAP_KEY || '').trim();
const BASE = 'https://restapi.amap.com';
const CACHE_TTL = 10 * 60 * 1000;
const cache = new Map();

async function amapGet(path, params) {
  const key = KEY();
  if (!key) return null;
  const url = new URL(`${BASE}${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  url.searchParams.set('key', key);
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const data = await response.json();
    return data?.status === '1' ? data : null;
  } catch (error) {
    console.error('[高德] 请求失败：', error.message);
    return null;
  }
}

/** 经纬度判空：数据库 NULL 经 Number() 会变成 0，必须先排除空值 */
function toCoordinate(lngRaw, latRaw) {
  if (lngRaw === null || lngRaw === undefined || lngRaw === '') return null;
  if (latRaw === null || latRaw === undefined || latRaw === '') return null;
  const lng = Number(lngRaw);
  const lat = Number(latRaw);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (lng === 0 && lat === 0) return null;
  return [lng, lat];
}

/** 终点坐标：优先任务终点经纬度，缺失时按交付详细地址地理编码 */
async function resolveDestination(input) {
  const coordinate = toCoordinate(input.end_longitude, input.end_latitude);
  if (coordinate) return coordinate.join(',');

  const address = String(input.delivery_address || input.delivery_area || '').trim();
  if (!address) return null;
  const data = await amapGet('/v3/geocode/geo', { address });
  return data?.geocodes?.[0]?.location || null;
}

/** 驾车导航距离（米 → km，保留 1 位小数）；相同起终点 10 分钟内复用结果 */
async function drivingDistanceKm(origin, destination) {
  const cacheKey = `${origin}|${destination}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expireAt > Date.now()) return cached.km;

  const data = await amapGet('/v3/direction/driving', {
    origin,
    destination,
    extensions: 'base',
    strategy: '0',
  });
  const meters = Number(data?.route?.paths?.[0]?.distance);
  if (!Number.isFinite(meters)) return null;

  const km = Math.round(meters / 100) / 10;
  if (cache.size > 500) cache.clear();
  cache.set(cacheKey, { km, expireAt: Date.now() + CACHE_TTL });
  return km;
}

/** 起点：最近一次上报点位；尚无上报点位时用出库点（出库即视为首个上报点） */
async function resolveOrigin(input) {
  const track = toCoordinate(input.lastTrack?.longitude, input.lastTrack?.latitude);
  if (track) return track.join(',');

  if (!input.outbound_date) return null;

  const start = toCoordinate(input.start_longitude, input.start_latitude);
  if (start) return start.join(',');

  const address = String(input.ship_location || '').trim();
  if (!address) return null;
  const data = await amapGet('/v3/geocode/geo', { address });
  return data?.geocodes?.[0]?.location || null;
}

/**
 * 起点 → 终点的剩余导航距离。
 * definitive=true 表示结果可以落库（含「算不出，应清空」）；
 * definitive=false 表示高德暂时失败，保留库里已有的剩余时间。
 * 已完结、未出库且无轨迹、或缺起点/终点时 km 为 null 且 definitive。
 */
async function fetchRemainingKm(input) {
  if (input.status === 'FINISHED') return { km: null, definitive: true };

  const origin = await resolveOrigin(input);
  if (!origin) return { km: null, definitive: true };

  const destination = await resolveDestination(input);
  if (!destination) return { km: null, definitive: true };

  const km = await drivingDistanceKm(origin, destination);
  if (km === null) return { km: null, definitive: false };
  return { km, definitive: true };
}

module.exports = {
  fetchRemainingKm,
};
