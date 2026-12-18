/**
 * 高德 Web 服务：剩余导航里程
 *
 * 预计剩余时间要落库给报表用，所以驾车距离在服务端算。
 * Key 用环境变量 AMAP_KEY（Web 服务 Key，与前端 VITE_AMAP_KEY 同一类）。
 * macOS 的 Node 默认证书链缺高德所用的 GlobalSign 根证书，npm 启动脚本
 * 已通过 NODE_EXTRA_CA_CERTS 指向系统根证书，缺省会报 UNABLE_TO_GET_ISSUER_CERT_LOCALLY。
 */

const { resolveRegionByAdcode } = require('./regions');

const KEY = () => String(process.env.AMAP_KEY || '').trim();
const BASE = 'https://restapi.amap.com';
const CACHE_TTL = 10 * 60 * 1000;
const cache = new Map();
const geocodeCache = new Map();
const QPS_RETRY_DELAYS = [450, 900];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function amapGet(path, params, detailed = false) {
  const key = KEY();
  if (!key) return detailed ? { data: null, error: '未配置高德 Web 服务 Key' } : null;
  const url = new URL(`${BASE}${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  url.searchParams.set('key', key);
  for (let attempt = 0; attempt <= QPS_RETRY_DELAYS.length; attempt += 1) {
    if (attempt > 0) await sleep(QPS_RETRY_DELAYS[attempt - 1]);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) return detailed ? { data: null, error: `高德接口返回 HTTP ${response.status}` } : null;
      const data = await response.json();
      if (data?.status === '1') return detailed ? { data, error: null } : data;
      if (data?.infocode === '10021' && attempt < QPS_RETRY_DELAYS.length) continue;
      const error = `高德接口 ${data?.infocode || '未知错误'}：${data?.info || '请求失败'}`;
      return detailed ? { data: null, error } : null;
    } catch (error) {
      console.error('[高德] 请求失败：', error.message);
      return detailed ? { data: null, error: error.message } : null;
    }
  }
  return detailed ? { data: null, error: '高德接口并发超限，请稍后重试' } : null;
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

/**
 * 货车导航距离（限高 4 米、策略 0 时间优先，米 → km，保留 1 位小数）；
 * 优先调用高德货车路径规划 /v4/direction/truck，若当前 Key 未开通货车服务则自动降级普通驾车 /v3/direction/driving。
 * 相同起终点 10 分钟内复用结果。
 */
async function drivingDistanceKm(origin, destination) {
  const cacheKey = `${origin}|${destination}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expireAt > Date.now()) return cached.km;

  let meters = NaN;
  const truckData = await amapGet('/v4/direction/truck', {
    origin,
    destination,
    size: '4',
    height: '4',
    strategy: '0',
  });
  const truckDist = Number(truckData?.data?.route?.paths?.[0]?.distance);
  if (Number.isFinite(truckDist) && truckDist > 0) {
    meters = truckDist;
  } else {
    const data = await amapGet('/v3/direction/driving', {
      origin,
      destination,
      extensions: 'base',
      strategy: '0',
    });
    meters = Number(data?.route?.paths?.[0]?.distance);
  }
  if (!Number.isFinite(meters)) return null;

  const km = Math.round(meters / 100) / 10;
  if (cache.size > 500) cache.clear();
  cache.set(cacheKey, { km, expireAt: Date.now() + CACHE_TTL });
  return km;
}

async function fetchDrivingPath(origin, destination) {
  const { data, error } = await amapGet('/v3/direction/driving', {
    origin: origin.join(','),
    destination: destination.join(','),
    extensions: 'base',
    strategy: '0',
  }, true);
  if (!data) throw new Error(error);
  const path = data?.route?.paths?.[0];
  const points = (path?.steps || []).flatMap((step) => String(step.polyline || '')
    .split(';')
    .filter(Boolean)
    .map((pair) => pair.split(',').map(Number))
    .filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat)));
  const distance = Number(path?.distance);
  const duration = Number(path?.duration);
  if (points.length < 2 || !Number.isFinite(distance) || !Number.isFinite(duration)) {
    throw new Error('高德返回的路线缺少折线、里程或耗时');
  }
  return { path: points, distance, duration };
}

/** 已发运：有出库时间，或手工单/试用车已提车（无 WMS 出库时间，用 ship_time）。 */
function departedForRoute(input) {
  if (input.outbound_date) return true;
  const directTransit = input.task_source === 'MANUAL' || input.task_type === 'TRIAL' || input.task_type === 'VALIDATION';
  return directTransit
    && input.ship_time
    && ['IN_TRANSIT', 'ARRIVED', 'FINISHED'].includes(input.status);
}

/** 起点：最近一次上报点位；尚无上报点位时用发运起点（出库或手工提车即视为首个上报点） */
async function resolveOrigin(input) {
  const track = toCoordinate(input.lastTrack?.longitude, input.lastTrack?.latitude);
  if (track) return track.join(',');

  if (!departedForRoute(input)) return null;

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
  if (['FINISHED', 'CANCELLED', 'ABNORMAL_END'].includes(input.status)) return { km: null, definitive: true };

  const origin = await resolveOrigin(input);
  if (!origin) return { km: null, definitive: true };

  const destination = await resolveDestination(input);
  if (!destination) return { km: null, definitive: true };

  const km = await drivingDistanceKm(origin, destination);
  if (km === null) return { km: null, definitive: false };
  return { km, definitive: true };
}

async function geocodeAddress(address) {
  const value = String(address || '').trim();
  if (!value) return null;
  const cached = geocodeCache.get(value);
  if (cached && cached.expireAt > Date.now()) return cached.coordinate;
  let data = await amapGet('/v3/geocode/geo', { address: value });
  let location = data?.geocodes?.[0]?.location;
  if (!location) {
    const cleaned = stripAddressModifiers(value);
    if (cleaned && cleaned !== value && cleaned.length >= 4) {
      data = await amapGet('/v3/geocode/geo', { address: cleaned });
      location = data?.geocodes?.[0]?.location;
    }
  }
  if (!location) return null;
  const [lng, lat] = String(location).split(',');
  const coordinate = toCoordinate(lng, lat);
  if (coordinate) {
    if (geocodeCache.size > 500) geocodeCache.clear();
    geocodeCache.set(value, { coordinate, expireAt: Date.now() + CACHE_TTL });
  }
  return coordinate;
}

function amapText(value) {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

function mergeAddressAndName(address, name) {
  if (!address) return name;
  if (!name || address.includes(name)) return address;
  if (name.includes(address)) return name;
  for (let length = Math.min(address.length, name.length); length > 0; length -= 1) {
    if (address.endsWith(name.slice(0, length))) return `${address}${name.slice(length)}`;
  }
  return `${address}${name}`;
}

function normalizeSearchText(value) {
  return amapText(value).toLowerCase().replace(/[\s,，。.．、;；:：()（）\-_—|｜/／>＞]+/g, '');
}

function containsCharsInOrder(text, keyword) {
  let offset = 0;
  for (const char of keyword) {
    const index = text.indexOf(char, offset);
    if (index < 0) return false;
    offset = index + 1;
  }
  return true;
}

function addressTipTexts(tip) {
  const district = amapText(tip?.district);
  const address = amapText(tip?.address);
  const name = amapText(tip?.name);
  return [
    `${district}${address}${name}`,
    `${name}${district}${address}`,
  ].map(normalizeSearchText);
}

/** 字序覆盖率：关键词中有多大比例的字符能按顺序在文本中命中 */
function charsInOrderScore(text, keyword) {
  if (!keyword.length) return 0;
  let offset = 0;
  let matched = 0;
  for (const char of keyword) {
    const index = text.indexOf(char, offset);
    if (index < 0) continue;
    matched += 1;
    offset = index + 1;
  }
  return matched / keyword.length;
}

/** 口头描述与微信/地图定位中的相对方位、距离修饰词 */
const ADDRESS_FILLER_WORDS = /(往东走|往西走|往南走|往北走|往东|往西|往南|往北|向东|向西|向南|向北|朝东|朝西|朝南|朝北|路东|路西|路南|路北|东侧|西侧|南侧|北侧|东面|西面|南面|北面|附近|旁边|对面)/g;
const ADDRESS_PAREN_DISTANCE = /[(（][^()（）]*(?:步行|距离?|约?\d+(?:\.\d+)?\s*(?:米|m)|[东南西北][侧方向角面边])[^()（）]*[)）]/gi;
const ADDRESS_DIRECTION_DISTANCE = /(?:交叉口|路口)?(?:正|偏)?(?:东南|东北|西南|西北|东|西|南|北)(?:方向|侧|面|角|边)?(?:约|大概)?\d+(?:\.\d+)?\s*(?:米|m)(?:左右|上下|处|以内)?/gi;
const ADDRESS_TAIL_DISTANCE = /(?:约|大概)?\d+(?:\.\d+)?\s*(?:米|m)(?:左右|上下|处|以内)?(?=$|[，,、\s])/gi;

/** 剥离地址中的相对方位与米数修饰（如“东50米”“（步行110米）”），保留主体地址 */
function stripAddressModifiers(value) {
  return String(value || '')
    .replace(ADDRESS_PAREN_DISTANCE, '')
    .replace(ADDRESS_DIRECTION_DISTANCE, '')
    .replace(ADDRESS_TAIL_DISTANCE, '')
    .replace(ADDRESS_FILLER_WORDS, '')
    .replace(/[，,、\s]+$/g, '')
    .trim();
}

/** 降级关键词序列：完整关键词 → 去方位/米数修饰词 → 剥离省市区前缀（适合整段粘贴的地址）→ 尾部逐步截短 */
function fallbackAddressKeywords(keyword) {
  const attempts = [];
  const push = (value) => {
    const text = String(value || '').trim();
    if (text.length >= 2 && !attempts.includes(text)) attempts.push(text);
  };
  push(keyword);
  const cleaned = stripAddressModifiers(keyword);
  push(cleaned);
  const base = cleaned || String(keyword || '').trim();
  const withoutRegion = base.replace(/^[^省市区县]{1,8}省(?:[^市区县]{1,8}市)?(?:[^区县]{1,8}[区县旗])?/, '').trim()
    || base.replace(/^[^市区县]{1,8}市(?:[^区县]{1,8}[区县旗])?/, '').trim();
  if (withoutRegion && withoutRegion !== base) {
    push(withoutRegion);
    const poiTail = withoutRegion.replace(/^.*?(?:大道|大街|路|街|巷|号)/, '').trim();
    if (poiTail.length >= 3) push(poiTail);
  }
  for (let length = base.length - 2; length >= 4 && attempts.length < 5; length -= 2) {
    push(base.slice(0, length));
  }
  return attempts.slice(0, 5);
}

/** 过滤并规范化高德提示；minScore < 1 时按字序覆盖率宽松匹配并按相关度排序 */
function filterAddressTips(tips, normalizedKeyword, { limit, minScore = 1, adcode = '' } = {}) {
  const seen = new Set();
  const list = [];
  for (const tip of tips) {
    const texts = addressTipTexts(tip);
    const score = minScore >= 1
      ? (texts.some((text) => containsCharsInOrder(text, normalizedKeyword)) ? 1 : 0)
      : Math.max(0, ...texts.map((text) => charsInOrderScore(text, normalizedKeyword)));
    if (score < minScore) continue;
    const item = normalizeAddressTip(tip);
    if (!item) continue;
    if (adcode && item.adcode !== adcode) continue;
    const key = `${item.formatted_address}|${item.longitude},${item.latitude}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ item, score });
  }
  if (minScore < 1) list.sort((a, b) => b.score - a.score);
  return list.slice(0, limit).map(({ item }) => item);
}

function normalizeAddressTip(tip) {
  const region = resolveRegionByAdcode(amapText(tip?.adcode));
  const [lng, lat] = amapText(tip?.location).split(',');
  const coordinate = toCoordinate(lng, lat);
  if (!region || !coordinate) return null;

  const name = amapText(tip.name);
  const address = amapText(tip.address);
  const detailAddress = mergeAddressAndName(address, name);
  if (!detailAddress) return null;

  const districtText = amapText(tip.district) || `${region.province_name}${region.city_name}${region.district_name}`;
  const formattedAddress = detailAddress.startsWith(districtText)
    ? detailAddress
    : `${districtText}${detailAddress}`;
  return {
    id: amapText(tip.id) || null,
    name: name || detailAddress,
    detail_address: detailAddress,
    formatted_address: formattedAddress,
    area: `${region.province_name}|${region.city_name}|${region.district_name}`,
    region_codes: [region.province_code, region.city_code, region.district_code],
    province: region.province_name,
    city: region.city_name,
    district: region.district_name,
    adcode: region.district_code,
    longitude: coordinate[0],
    latitude: coordinate[1],
  };
}

async function suggestAddresses(keyword, { city = '', limit = 10 } = {}) {
  const normalizedKeyword = normalizeSearchText(keyword);
  if (!normalizedKeyword) return [];
  const cityValue = String(city || '').trim();
  const targetRegion = resolveRegionByAdcode(cityValue);
  const targetAdcode = targetRegion?.district_code || '';
  const targetAreaPrefix = targetRegion
    ? `${targetRegion.province_name}${targetRegion.city_name}${targetRegion.district_name}`
    : '';
  const attempts = fallbackAddressKeywords(keyword);

  const requestTips = async (kw) => {
    const params = { keywords: kw };
    if (cityValue) {
      params.city = cityValue;
      params.citylimit = 'true';
    }
    const data = await amapGet('/v3/assistant/inputtips', params);
    if (!data) return null;
    return Array.isArray(data.tips) ? data.tips : [];
  };

  // 完整关键词严格匹配，命中直接返回，精准场景行为不变。
  const firstTips = await requestTips(attempts[0]);
  if (firstTips === null) return null;
  const strict = filterAddressTips(firstTips, normalizedKeyword, { limit, adcode: targetAdcode });
  if (strict.length) return strict;

  // 降级：聚合「完整关键词覆盖率 ≥60% 的宽松候选」与「去方位词/截短关键词的严格命中」，
  // 统一按对完整关键词的字序覆盖率排序，让最接近输入描述的候选排在前面。
  const collected = new Map();
  const collect = (items) => {
    for (const item of items) {
      const key = `${item.formatted_address}|${item.longitude},${item.latitude}`;
      if (collected.has(key)) continue;
      const score = charsInOrderScore(normalizeSearchText(item.formatted_address), normalizedKeyword);
      collected.set(key, { item, score });
    }
  };
  collect(filterAddressTips(firstTips, normalizedKeyword, { limit, minScore: 0.6, adcode: targetAdcode }));

  for (const attemptKeyword of attempts.slice(1)) {
    const tips = await requestTips(attemptKeyword);
    if (tips === null) return null;
    collect(filterAddressTips(tips, normalizeSearchText(attemptKeyword), { limit, adcode: targetAdcode }));
  }

  if (collected.size > 0) {
    return [...collected.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ item }) => item);
  }

  // 兜底：完整粘贴的“省市区+路名+门店（+方位米数）”在输入提示里经常无结果，改用地理编码接口解析行政区与坐标
  const rawKeyword = String(keyword || '').trim();
  const cleanedKeyword = stripAddressModifiers(rawKeyword);
  const geoCity = targetRegion?.city_code || cityValue;
  const buildGeoQuery = (kw) => {
    const address = targetAreaPrefix ? fullAddress(targetAreaPrefix, kw) : kw;
    return geoCity ? { address, city: geoCity } : { address };
  };
  let geoData = await amapGet('/v3/geocode/geo', buildGeoQuery(rawKeyword));
  let geocodes = Array.isArray(geoData?.geocodes) ? geoData.geocodes : [];
  if (!geocodes.length && cleanedKeyword && cleanedKeyword !== rawKeyword && cleanedKeyword.length >= 4) {
    geoData = await amapGet('/v3/geocode/geo', buildGeoQuery(cleanedKeyword));
    geocodes = Array.isArray(geoData?.geocodes) ? geoData.geocodes : [];
  }
  const fallbackList = [];
  for (const geo of geocodes.slice(0, limit)) {
    const region = resolveRegionByAdcode(amapText(geo?.adcode));
    const [lng, lat] = amapText(geo?.location).split(',');
    const coordinate = toCoordinate(lng, lat);
    if (!region || !coordinate) continue;
    if (targetAdcode && region.district_code !== targetAdcode) continue;
    const formatted = amapText(geo.formatted_address) || String(keyword || '').trim();
    // 地理编码对无意义输入会模糊返回无关行政区，按关键词字序覆盖率过滤，避免误导性候选
    if (charsInOrderScore(normalizeSearchText(formatted), normalizedKeyword) < 0.5) continue;
    const prefix = `${region.province_name}${region.city_name}${region.district_name}`;
    const stripped = formatted.startsWith(prefix) ? formatted.slice(prefix.length) : formatted;
    const detail = stripped || amapText(geo.street) || formatted;
    fallbackList.push({
      id: null,
      name: detail,
      detail_address: detail,
      formatted_address: formatted,
      area: `${region.province_name}|${region.city_name}|${region.district_name}`,
      region_codes: [region.province_code, region.city_code, region.district_code],
      province: region.province_name,
      city: region.city_name,
      district: region.district_name,
      adcode: region.district_code,
      longitude: coordinate[0],
      latitude: coordinate[1],
    });
  }
  return fallbackList;
}

function fullAddress(area, address, fallback = '') {
  const region = String(area || '').replace(/[|｜/／>＞、]+/g, '').trim();
  const detail = String(address || '').trim();
  if (detail && region && detail.startsWith(region)) return detail;
  const combined = `${region}${detail}`;
  return combined || String(fallback || '').trim() || null;
}

async function calculateActualMileage(task, endLongitude, endLatitude) {
  const destination = toCoordinate(endLongitude, endLatitude);
  if (!destination) return null;
  const startAddress = fullAddress(task.pickup_area, task.pickup_address, task.ship_location);
  let origin = toCoordinate(task.start_longitude, task.start_latitude);
  if (!origin && startAddress) origin = await geocodeAddress(startAddress);
  if (!origin) return { mileage: null, startAddress, startCoordinate: null };
  const mileage = await drivingDistanceKm(origin.join(','), destination.join(','));
  return { mileage, startAddress, startCoordinate: origin };
}

/** 逆地理编码：坐标 → 地址；失败返回 null */
async function reverseGeocode(longitude, latitude) {
  const data = await amapGet('/v3/geocode/regeo', {
    location: `${longitude},${latitude}`,
    extensions: 'base',
    radius: 500,
  });
  const regeocode = data?.regeocode;
  const address = regeocode?.formatted_address ?? regeocode?.formattedAddress;
  return typeof address === 'string' && address.trim() ? address.trim() : null;
}

module.exports = {
  fetchRemainingKm,
  geocodeAddress,
  suggestAddresses,
  drivingDistanceKm,
  fetchDrivingPath,
  fullAddress,
  calculateActualMileage,
  reverseGeocode,
  resolveOrigin,
};
