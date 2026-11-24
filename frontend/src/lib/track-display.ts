/**
 * 运单轨迹展示规则（与《运输轨迹展示优化需求》一致）。
 * 坐标一律是高德 GCJ-02 的 [lng, lat]，不做坐标系转换。
 */

export type LngLat = [number, number]

export interface TrackPoint {
  id?: number | string
  report_time?: string | null
  longitude: number | string
  latitude: number | string
  location_desc?: string | null
  speed?: number | string | null
  route_path?: LngLat[] | string | null
  route_distance?: number | null
  route_duration?: number | null
  route_status?: 'SUCCESS' | 'FAILED' | 'SKIPPED' | 'REJECTED' | null
  route_error?: string | null
}

export interface Place {
  name: string
  lng: number
  lat: number
}

export interface Report {
  index: number
  time: number
  pos: LngLat
  desc: string
  speed: number | null
  route: RoutedPath | null
}

export interface RoutedPath {
  coords: LngLat[]
  distance: number
}

export interface Segment {
  from: Report
  to: Report
  coords: LngLat[]
  distance: number
  kmh: number
  /** 规划失败或判定绕路，退回直线 */
  estimated: boolean
}

export interface Gap {
  /** null 表示发车到第一个上报点 */
  from: Report | null
  to: Report
  coords: LngLat[]
  hours: number
  estimated: boolean
}

export interface Stop {
  from: Report
  to: Report
  hours: number
  pos: LngLat
}

export const RULES = {
  stopRadiusM: 1500,
  stopMinReports: 2,
  minRouteM: 300,
  // 绕湖、进城的导航距离常常是直线的 2 倍多，2 倍会把正常道路退成直线
  detourRatio: 4,
  truckKmh: 62,
  fastKmh: 50,
  slowKmh: 30,
  dotMinZoom: 8,
  signalLostHours: 2,
}

const HOUR = 3600_000

export function parseTime(raw: string | null | undefined): number | null {
  if (!raw) return null
  const t = new Date(String(raw).replace(' ', 'T')).getTime()
  return Number.isFinite(t) ? t : null
}

function storedRoute(track: TrackPoint): RoutedPath | null {
  if (track.route_status && track.route_status !== 'SUCCESS') return null
  try {
    const raw = typeof track.route_path === 'string' ? JSON.parse(track.route_path) : track.route_path
    if (!Array.isArray(raw)) return null
    const coords = raw.filter((pos): pos is LngLat =>
      Array.isArray(pos) && pos.length === 2 && Number.isFinite(Number(pos[0])) && Number.isFinite(Number(pos[1]))
    ).map((pos): LngLat => [Number(pos[0]), Number(pos[1])])
    if (coords.length < 2) return null
    const storedDistance = Number(track.route_distance)
    return { coords, distance: storedDistance > 0 ? storedDistance : pathLength(coords) }
  } catch {
    return null
  }
}

export function toReports(tracks: TrackPoint[]): Report[] {
  const out: Report[] = []
  tracks.forEach((t, index) => {
    const lng = Number(t.longitude)
    const lat = Number(t.latitude)
    const time = parseTime(t.report_time)
    const rawSpeed = t.speed === null || t.speed === undefined || t.speed === '' ? null : Number(t.speed)
    const speed = rawSpeed !== null && Number.isFinite(rawSpeed) ? rawSpeed : null
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || time === null) return
    out.push({ index, time, pos: [lng, lat], desc: t.location_desc ?? '', speed, route: storedRoute(t) })
  })
  return out.sort((a, b) => a.time - b.time)
}

export function distance([lng1, lat1]: LngLat, [lng2, lat2]: LngLat): number {
  const R = 6371000
  const rad = (d: number) => (d * Math.PI) / 180
  const dLat = rad(lat2 - lat1)
  const dLng = rad(lng2 - lng1)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

export function pathLength(path: LngLat[]): number {
  let total = 0
  for (let i = 1; i < path.length; i++) total += distance(path[i - 1], path[i])
  return total
}

/** Web Mercator 屏幕方向（正北为 0，顺时针） */
export function screenBearing([lng1, lat1]: LngLat, [lng2, lat2]: LngLat): number {
  const y = (lat: number) => (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180) / Math.PI
  return (Math.atan2(lng2 - lng1, y(lat2) - y(lat1)) * 180) / Math.PI
}

export function along(path: LngLat[], target: number): { pos: LngLat; heading: number } | null {
  let walked = 0
  for (let i = 1; i < path.length; i++) {
    const step = distance(path[i - 1], path[i])
    if (step > 0 && walked + step >= target) {
      const t = (target - walked) / step
      const pos: LngLat = [
        path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t,
        path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t,
      ]
      return { pos, heading: screenBearing(path[i - 1], path[i]) }
    }
    walked += step
  }
  return null
}

/** 规划结果是否可用：失败或绕路超过阈值都退回直线 */
export function acceptRoute(a: LngLat, b: LngLat, routed: RoutedPath | null): RoutedPath | null {
  if (!routed || routed.coords.length < 2) return null
  const straight = distance(a, b)
  if (straight > RULES.minRouteM && routed.distance > straight * RULES.detourRatio) return null
  return routed
}

export function buildSegments(reports: Report[], routes: Map<string, RoutedPath | null>): Segment[] {
  const segments: Segment[] = []
  for (let i = 1; i < reports.length; i++) {
    const from = reports[i - 1]
    const to = reports[i]
    const hours = (to.time - from.time) / HOUR
    const routed = to.route ?? routes.get(segmentKey(from.pos, to.pos)) ?? null
    const coords = routed?.coords ?? [from.pos, to.pos]
    const dist = routed?.distance ?? distance(from.pos, to.pos)
    segments.push({
      from,
      to,
      coords,
      distance: dist,
      kmh: hours > 0 ? dist / 1000 / hours : 0,
      estimated: !routed && distance(from.pos, to.pos) >= RULES.minRouteM,
    })
  }
  return segments
}

export function findStops(reports: Report[]): Stop[] {
  const stops: Stop[] = []
  let i = 0
  while (i < reports.length) {
    let j = i
    while (j + 1 < reports.length && distance(reports[i].pos, reports[j + 1].pos) < RULES.stopRadiusM) j++
    if (j - i + 1 >= RULES.stopMinReports) {
      const run = reports.slice(i, j + 1)
      let parked: Report | null = null
      for (let k = run.length - 1; k >= 0; k--) {
        if (run[k].speed === 0) {
          parked = run[k]
          break
        }
      }
      stops.push({
        from: reports[i],
        to: reports[j],
        hours: (reports[j].time - reports[i].time) / HOUR,
        // 平均坐标可能落在道路外，优先锚定最后一个实际零速上报点。
        pos: parked?.pos ?? [run.reduce((s, r) => s + r.pos[0], 0) / run.length, run.reduce((s, r) => s + r.pos[1], 0) / run.length],
      })
      i = j + 1
    } else {
      i++
    }
  }
  return stops
}

export function segmentKey(a: LngLat, b: LngLat): string {
  return `${a[0].toFixed(5)},${a[1].toFixed(5)};${b[0].toFixed(5)},${b[1].toFixed(5)}`
}

export function speedColor(kmh: number): string {
  if (kmh >= RULES.fastKmh) return '#16a34a'
  if (kmh >= RULES.slowKmh) return '#eab308'
  return '#ef4444'
}

const fmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

export function formatTime(t: number): string {
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]))
  return `${p.month}-${p.day} ${p.hour}:${p.minute}`
}

export function formatHours(h: number): string {
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} 分钟`
  if (h < 10 && Math.abs(h - Math.round(h)) > 0.05) return `${h.toFixed(1)} 小时`
  if (h < 48) return `${Math.round(h)} 小时`
  const days = Math.floor(h / 24)
  const rest = Math.round(h % 24)
  return rest ? `${days} 天 ${rest} 小时` : `${days} 天`
}
