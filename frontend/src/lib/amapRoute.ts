/**
 * 高德 Web 服务：剩余导航里程（浏览器直连）
 *
 * 直连 restapi.amap.com：该接口已开放 CORS，浏览器复用系统证书链；
 * 服务端 Node 在部分环境缺少 GlobalSign 根证书，fetch 会证书校验失败。
 */

const KEY = (import.meta.env.VITE_AMAP_KEY as string | undefined)?.trim() ?? ''
const BASE = 'https://restapi.amap.com'
const CACHE_TTL = 10 * 60 * 1000
const cache = new Map<string, { km: number; expireAt: number }>()

interface AmapEnvelope {
  status?: string
  infocode?: string
  info?: string
}

interface GeocodeData extends AmapEnvelope {
  geocodes?: { location?: string }[]
}

interface DrivingData extends AmapEnvelope {
  route?: { paths?: { distance?: string }[] }
}

interface DrivingPathData extends AmapEnvelope {
  route?: {
    paths?: Array<{
      distance?: string
      duration?: string
      steps?: Array<{ polyline?: string }>
    }>
  }
}

/** 驾车规划结果：折线坐标（[lng, lat]）+ 里程 + 耗时 */
export interface DrivingPathResult {
  path: Array<[number, number]>
  km: number
  minutes: number
}

const MIN_REQUEST_INTERVAL_MS = 360
const QPS_RETRY_DELAYS = [450, 900]
let requestQueue: Promise<void> = Promise.resolve()
let lastRequestAt = 0

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function scheduleAmapSlot(): Promise<void> {
  const next = requestQueue.then(async () => {
    const waitMs = lastRequestAt + MIN_REQUEST_INTERVAL_MS - Date.now()
    if (waitMs > 0) await sleep(waitMs)
    lastRequestAt = Date.now()
  })
  requestQueue = next.catch(() => {})
  return next
}

async function amapGet<T extends AmapEnvelope>(
  path: string,
  params: Record<string, string>,
): Promise<T | null> {
  if (!KEY) return null
  const url = new URL(`${BASE}${path}`)
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
  url.searchParams.set('key', KEY)
  for (let attempt = 0; attempt <= QPS_RETRY_DELAYS.length; attempt += 1) {
    if (attempt > 0) await sleep(QPS_RETRY_DELAYS[attempt - 1])
    await scheduleAmapSlot()
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(8000) })
      if (!response.ok) return null
      const data = (await response.json()) as T
      if (data?.status === '1') return data
      if (data?.infocode === '10021' && attempt < QPS_RETRY_DELAYS.length) continue
      return null
    } catch {
      return null
    }
  }
  return null
}

export interface RemainingRouteInput {
  status?: string | null
  task_source?: string | null
  task_type?: string | null
  /** 出库时间：未出库不计算剩余时间；手工单和试用车用提车时间表示已经发运 */
  outbound_date?: string | null
  ship_time?: string | null
  start_longitude?: number | string | null
  start_latitude?: number | string | null
  /** 出库点位（提车/发运地点），无轨迹点时作为初始上报点 */
  ship_location?: string | null
  end_longitude?: number | string | null
  end_latitude?: number | string | null
  delivery_area?: string | null
  delivery_address?: string | null
  lastTrack?: { longitude?: number | string | null; latitude?: number | string | null } | null
}

/** 经纬度判空：数据库 NULL 经 Number() 会变成 0，必须先排除空值 */
function toCoordinate(
  lngRaw: number | string | null | undefined,
  latRaw: number | string | null | undefined,
): [number, number] | null {
  if (lngRaw === null || lngRaw === undefined || lngRaw === '') return null
  if (latRaw === null || latRaw === undefined || latRaw === '') return null
  const lng = Number(lngRaw)
  const lat = Number(latRaw)
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
  if (lng === 0 && lat === 0) return null
  return [lng, lat]
}

/** 终点坐标：优先 CRM 下发经纬度，缺失时按交付详细地址地理编码 */
async function resolveDestination(input: RemainingRouteInput): Promise<string | null> {
  const coordinate = toCoordinate(input.end_longitude, input.end_latitude)
  if (coordinate) return coordinate.join(',')

  const address = (input.delivery_address || input.delivery_area || '').trim()
  if (!address) return null
  const data = await amapGet<GeocodeData>('/v3/geocode/geo', { address })
  return data?.geocodes?.[0]?.location || null
}

const geocodeCache = new Map<string, { location: string; expireAt: number }>()
const geocodeInflight = new Map<string, Promise<string | null>>()
const drivingInflight = new Map<string, Promise<number | null>>()

async function geocodeLocation(address: string): Promise<string | null> {
  const text = address.trim()
  if (!text) return null
  const cached = geocodeCache.get(text)
  if (cached && cached.expireAt > Date.now()) return cached.location
  const pending = geocodeInflight.get(text)
  if (pending) return pending

  const promise = (async () => {
    try {
      const data = await amapGet<GeocodeData>('/v3/geocode/geo', { address: text })
      const location = data?.geocodes?.[0]?.location || null
      if (location) {
        if (geocodeCache.size > 500) geocodeCache.clear()
        geocodeCache.set(text, { location, expireAt: Date.now() + CACHE_TTL })
      }
      return location
    } finally {
      geocodeInflight.delete(text)
    }
  })()
  geocodeInflight.set(text, promise)
  return promise
}

/** 用详细地址预览驾车里程（km）。创建发运任务时展示，同一段路 10 分钟内不重复请求。 */
export async function previewRouteKm(originAddress: string, destinationAddress: string): Promise<number | null> {
  const [origin, destination] = await Promise.all([
    geocodeLocation(originAddress),
    geocodeLocation(destinationAddress),
  ])
  if (!origin || !destination) return null
  return drivingDistanceKm(origin, destination)
}

/** 驾车导航距离（米 → km，保留 1 位小数）；相同起终点 10 分钟内复用结果 */
async function drivingDistanceKm(origin: string, destination: string): Promise<number | null> {
  const cacheKey = `${origin}|${destination}`
  const cached = cache.get(cacheKey)
  if (cached && cached.expireAt > Date.now()) return cached.km
  const pending = drivingInflight.get(cacheKey)
  if (pending) return pending

  const promise = (async () => {
    try {
      const data = await amapGet<DrivingData>('/v3/direction/driving', {
        origin,
        destination,
        extensions: 'base',
        strategy: '0',
      })
      const meters = Number(data?.route?.paths?.[0]?.distance)
      if (!Number.isFinite(meters)) return null

      const km = Math.round(meters / 100) / 10
      if (cache.size > 500) cache.clear()
      cache.set(cacheKey, { km, expireAt: Date.now() + CACHE_TTL })
      return km
    } finally {
      drivingInflight.delete(cacheKey)
    }
  })()
  drivingInflight.set(cacheKey, promise)
  return promise
}

/**
 * 起点：最近一次上报点位；尚无上报点位时用发运起点。
 * 手工单和试用车没有出库时间，提车后的 ship_time 视为已经发运。
 */
async function resolveOrigin(input: RemainingRouteInput): Promise<string | null> {
  const track = toCoordinate(input.lastTrack?.longitude, input.lastTrack?.latitude)
  if (track) return track.join(',')

  const directDeparted = (input.task_source === 'MANUAL' || input.task_type === 'TRIAL' || input.task_type === 'VALIDATION')
    && Boolean(input.ship_time)
    && ['IN_TRANSIT', 'ARRIVED', 'FINISHED'].includes(input.status || '')
  if (!input.outbound_date && !directDeparted) return null

  const start = toCoordinate(input.start_longitude, input.start_latitude)
  if (start) return start.join(',')

  const address = (input.ship_location || '').trim()
  if (!address) return null
  const data = await amapGet<GeocodeData>('/v3/geocode/geo', { address })
  return data?.geocodes?.[0]?.location || null
}

/** 起点 → 终点的剩余导航距离（km）；已完结、未出库或缺起点/终点时返回 null */
export async function fetchRemainingKm(input: RemainingRouteInput): Promise<number | null> {
  if (input.status === 'FINISHED') return null

  const origin = await resolveOrigin(input)
  if (!origin) return null

  const destination = await resolveDestination(input)
  if (!destination) return null

  return drivingDistanceKm(origin, destination)
}

const pathCache = new Map<string, { value: DrivingPathResult | null; expireAt: number }>()

function parsePolyline(raw?: string): Array<[number, number]> {
  if (!raw) return []
  const points: Array<[number, number]> = []
  for (const pair of raw.split(';')) {
    const [lng, lat] = pair.split(',').map(Number)
    if (Number.isFinite(lng) && Number.isFinite(lat)) points.push([lng, lat])
  }
  return points
}

/**
 * 两点之间的驾车规划折线（贴合道路），用于轨迹分段与剩余路线。
 * 失败结果短时缓存，避免同一线路反复请求。
 */
export async function fetchDrivingPath(
  origin: [number, number],
  destination: [number, number],
): Promise<DrivingPathResult | null> {
  const cacheKey = `${origin[0]},${origin[1]}|${destination[0]},${destination[1]}`
  const cached = pathCache.get(cacheKey)
  if (cached && cached.expireAt > Date.now()) return cached.value

  const data = await amapGet<DrivingPathData>('/v3/direction/driving', {
    origin: origin.join(','),
    destination: destination.join(','),
    extensions: 'base',
    strategy: '0',
  })
  const path = data?.route?.paths?.[0]
  const points = (path?.steps ?? []).flatMap((step) => parsePolyline(step.polyline))
  const km = Number(path?.distance) / 1000
  const minutes = Number(path?.duration) / 60
  const result =
    points.length >= 2 && Number.isFinite(km) && Number.isFinite(minutes)
      ? { path: points, km: Math.round(km * 10) / 10, minutes: Math.round(minutes) }
      : null

  if (result) {
    if (pathCache.size > 800) pathCache.clear()
    pathCache.set(cacheKey, { value: result, expireAt: Date.now() + CACHE_TTL })
  }
  return result
}
