<script setup lang="ts">
/**
 * 运单详情轨迹地图（Leaflet + 高德标准栅格瓦片）。
 * 显示规则见《运输轨迹展示优化需求》：只突出关键点、轨迹贴合道路、
 * 剩余路线和预计到达、按车速着色和方向箭头。全国总览仍用 ChinaMap。
 */
import 'leaflet/dist/leaflet.css'
import L from 'leaflet'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import {
  RULES,
  along,
  buildSegments,
  distance,
  findStops,
  formatHours,
  formatTime,
  parseTime,
  pathLength,
  segmentKey,
  speedColor,
  toReports,
  type Gap,
  type LngLat,
  type Place,
  type Report,
  type RoutedPath,
  type TrackPoint,
} from '@/lib/track-display'
import { routePairs, type RouteFn } from '@/lib/track-route'

export interface TrackStats {
  travelledKm: number
  remainingKm: number | null
  /** 最后上报时间加上剩余里程 ÷ 500 km/天；没有有效剩余里程时为 null */
  eta: number | null
  avgMovingKmh: number | null
  stopCount: number
  stopHours: number
  lastReportAt: number | null
  signalLost: boolean
}

const props = withDefaults(
  defineProps<{
    tracks: TrackPoint[]
    origin?: Place | null
    dest?: Place | null
    departedAt?: string | null
    arrived?: boolean
    plate?: string
    activeIndex?: number | null
    /** [上, 右, 下, 左]，给盖在地图上的面板留位置 */
    fitPadding?: [number, number, number, number]
    height?: number | string
    router?: RouteFn
    now?: number
  }>(),
  {
    origin: null,
    dest: null,
    departedAt: null,
    arrived: false,
    plate: '',
    activeIndex: null,
    fitPadding: () => [48, 48, 48, 48],
    height: 520,
    router: undefined,
    now: undefined,
  },
)

const emit = defineEmits<{
  select: [index: number]
  stats: [stats: TrackStats]
}>()

const canvas = ref<HTMLElement | null>(null)
const map = shallowRef<L.Map | null>(null)
const routing = ref<{ done: number; total: number } | null>(null)
const routeUnavailable = ref(false)
const tileState = ref<'loading' | 'ok' | 'error'>('loading')
const routes = shallowRef(new Map<string, RoutedPath | null>())

let layer: L.LayerGroup | null = null
let activeLayer: L.Layer | null = null
let resizeObserver: ResizeObserver | null = null
let routeRun = 0
let lastStats = ''

const BRAND = '#2563eb'
const MUTED = '#64748b'
const ROUTE_LANE_OFFSET_M = 6
const ll = ([lng, lat]: LngLat): L.LatLngTuple => [lat, lng]

// 往返路线沿各自行驶方向右偏，避免同一路段的后绘制线路盖住先绘制线路。
function offsetPath(path: LngLat[], meters: number): LngLat[] {
  return path.map((pos, index) => {
    const before = path[Math.max(0, index - 1)]
    const after = path[Math.min(path.length - 1, index + 1)]
    const lngScale = Math.cos((pos[1] * Math.PI) / 180)
    const dx = (after[0] - before[0]) * lngScale
    const dy = after[1] - before[1]
    const length = Math.hypot(dx, dy)
    if (length === 0) return pos
    const east = (dy / length) * meters
    const north = (-dx / length) * meters
    return [pos[0] + east / (111320 * lngScale), pos[1] + north / 111320]
  })
}

function cross(a: LngLat, b: LngLat): number {
  return a[0] * b[1] - a[1] * b[0]
}

function routeIntersections(a: LngLat[], b: LngLat[]): { a: number[]; b: number[] } {
  const cumulative = (path: LngLat[]) => {
    const values = [0]
    for (let i = 1; i < path.length; i++) values.push(values[i - 1] + distance(path[i - 1], path[i]))
    return values
  }
  const ac = cumulative(a)
  const bc = cumulative(b)
  const hits = { a: [] as number[], b: [] as number[] }
  const add = (i: number, j: number, t: number, u: number) => {
    hits.a.push(ac[i - 1] + distance(a[i - 1], a[i]) * t)
    hits.b.push(bc[j - 1] + distance(b[j - 1], b[j]) * u)
  }
  for (let i = 1; i < a.length; i++) {
    const r: LngLat = [a[i][0] - a[i - 1][0], a[i][1] - a[i - 1][1]]
    const rr = r[0] * r[0] + r[1] * r[1]
    if (rr === 0) continue
    for (let j = 1; j < b.length; j++) {
      const s: LngLat = [b[j][0] - b[j - 1][0], b[j][1] - b[j - 1][1]]
      const ss = s[0] * s[0] + s[1] * s[1]
      if (ss === 0) continue
      const qp: LngLat = [b[j - 1][0] - a[i - 1][0], b[j - 1][1] - a[i - 1][1]]
      const denominator = cross(r, s)
      if (Math.abs(denominator) > 1e-12) {
        const t = cross(qp, s) / denominator
        const u = cross(qp, r) / denominator
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) add(i, j, t, u)
        continue
      }
      if (Math.abs(cross(qp, r)) > 1e-12) continue
      const t0 = (qp[0] * r[0] + qp[1] * r[1]) / rr
      const t1 = t0 + (s[0] * r[0] + s[1] * r[1]) / rr
      const start = Math.max(0, Math.min(t0, t1))
      const end = Math.min(1, Math.max(t0, t1))
      if (start > end) continue
      for (const t of start === end ? [start] : [start, end]) {
        const lng = a[i - 1][0] + r[0] * t - b[j - 1][0]
        const lat = a[i - 1][1] + r[1] * t - b[j - 1][1]
        add(i, j, t, (lng * s[0] + lat * s[1]) / ss)
      }
    }
  }
  return hits
}

function junctionArrowPositions(length: number, distances: number[]): number[] {
  const sorted = distances.filter((d) => d >= 0 && d <= length).sort((a, b) => a - b)
  const clusters: Array<{ from: number; to: number }> = []
  for (const d of sorted) {
    const last = clusters[clusters.length - 1]
    if (last && d - last.to <= 120) last.to = d
    else clusters.push({ from: d, to: d })
  }
  const positions: number[] = []
  for (const cluster of clusters) {
    const boundaries = cluster.to - cluster.from < 1 ? [cluster.from] : [cluster.from, cluster.to]
    for (const boundary of boundaries) {
      const at = boundary <= 0
        ? Math.min(80, length / 2)
        : boundary >= length
          ? Math.max(80, length - 80)
          : Math.min(length - 20, boundary + 60)
      if (at >= 0 && at <= length && !positions.some((p) => Math.abs(p - at) < 100)) positions.push(at)
    }
  }
  return positions
}

const reports = computed(() => toReports(props.tracks))
const currentTime = computed(() => props.now ?? Date.now())
const departedAt = computed(() => parseTime(props.departedAt))
const lastReport = computed<Report | null>(() => reports.value[reports.value.length - 1] ?? null)
const signalLost = computed(() => {
  if (props.arrived) return false
  const last = lastReport.value
  return !!last && (currentTime.value - last.time) / 3600_000 > RULES.signalLostHours
})

const remainingPair = computed<[LngLat, LngLat] | null>(() => {
  const rs = reports.value
  const o = props.origin
  const d = props.dest
  if (!d || props.arrived) return null
  const start: LngLat | null = rs.length ? rs[rs.length - 1].pos : o ? [o.lng, o.lat] : null
  if (!start || distance(start, [d.lng, d.lat]) < RULES.minRouteM) return null
  return [start, [d.lng, d.lat]]
})

const model = computed(() => {
  const rs = reports.value
  const segments = buildSegments(rs, routes.value)
  const stops = findStops(rs)
  const o = props.origin
  const d = props.dest

  let departure: Gap | null = null
  if (o && rs.length && distance([o.lng, o.lat], rs[0].pos) >= RULES.minRouteM) {
    const routed = rs[0].route ?? routes.value.get(segmentKey([o.lng, o.lat], rs[0].pos))
    departure = {
      from: null,
      to: rs[0],
      coords: routed?.coords ?? [[o.lng, o.lat], rs[0].pos],
      hours: departedAt.value ? Math.max(0, (rs[0].time - departedAt.value) / 3600_000) : 0,
      estimated: !routed,
    }
  }

  let remaining: RoutedPath | null = null
  if (d && !props.arrived) {
    const start: LngLat | null = rs.length ? rs[rs.length - 1].pos : o ? [o.lng, o.lat] : null
    if (start && distance(start, [d.lng, d.lat]) >= RULES.minRouteM) {
      const routed = routes.value.get(segmentKey(start, [d.lng, d.lat]))
      remaining = routed ?? { coords: [start, [d.lng, d.lat]], distance: distance(start, [d.lng, d.lat]) }
    }
  }

  const travelled =
    segments.reduce((s, x) => s + x.distance, 0) +
    (departure ? pathLength(departure.coords) : 0)
  const stopHours = stops.reduce((s, x) => s + x.hours, 0)
  const movingHours = segments.reduce((s, x) => s + (x.to.time - x.from.time) / 3600_000, 0) - stopHours
  const last = rs[rs.length - 1]
  const remainingKm = props.arrived ? 0 : remaining ? remaining.distance / 1000 : null
  const eta =
    remainingKm != null && remainingKm > 0 && last
      ? last.time + (remainingKm / 500) * 24 * 3600_000
      : null

  const stats: TrackStats = {
    travelledKm: travelled / 1000,
    remainingKm,
    eta,
    avgMovingKmh: movingHours > 0.5 ? segments.reduce((s, x) => s + x.distance, 0) / 1000 / movingHours : null,
    stopCount: stops.length,
    stopHours,
    lastReportAt: last?.time ?? null,
    signalLost: signalLost.value,
  }
  return { segments, stops, departure, remaining, stats }
})

function emitStats() {
  const serialized = JSON.stringify(model.value.stats)
  if (serialized === lastStats) return
  lastStats = serialized
  emit('stats', model.value.stats)
}

function divIcon(html: string, size: [number, number] = [0, 0], anchor?: [number, number]) {
  return L.divIcon({ className: 'tm-icon', html, iconSize: size, iconAnchor: anchor })
}

function pin(label: string, color: string) {
  return divIcon(`<div class="tm-pin" style="--c:${color}"><span>${label}</span></div>`, [30, 38], [15, 38])
}

function truck(color: string, pulse: boolean) {
  return divIcon(
    `<div class="tm-truck${pulse ? ' tm-truck--pulse' : ''}" style="--c:${color}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h11v9H3z"/><path d="M14 9h4l3 3v3h-7"/><circle cx="7" cy="17" r="1.6"/><circle cx="17" cy="17" r="1.6"/></svg></div>`,
    [34, 34],
    [17, 17],
  )
}

function casing(coords: LngLat[], weight: number, group: L.LayerGroup) {
  L.polyline(coords.map(ll), { color: '#fff', weight, opacity: 0.95, lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(group)
}

interface PathLabel {
  marker: L.Marker
  path: LngLat[]
  priority: number
}
let pathLabels: PathLabel[] = []

const LABEL_SPOTS = [0.5, 0.35, 0.65, 0.25, 0.75]

function pathLabel(path: LngLat[], text: string, cls: string, priority: number, group: L.LayerGroup) {
  const mid = along(path, pathLength(path) * LABEL_SPOTS[0])
  if (!mid) return
  const marker = L.marker(ll(mid.pos), {
    interactive: false,
    keyboard: false,
    icon: divIcon(`<div class="tm-path-label ${cls}">${text}</div>`),
    zIndexOffset: 800,
  }).addTo(group)
  pathLabels.push({ marker, path, priority })
}

const TIP_SIDES: Array<{ direction: 'left' | 'top' | 'bottom' | 'right'; step: [number, number] }> = [
  { direction: 'left', step: [-22, 0] },
  { direction: 'top', step: [0, -22] },
  { direction: 'bottom', step: [0, 18] },
  { direction: 'right', step: [22, 0] },
]
let truckMarker: L.Marker | null = null

function boxesOverlap(a: DOMRect, b: DOMRect) {
  return a.left < b.right + 6 && a.right > b.left - 6 && a.top < b.bottom + 6 && a.bottom > b.top - 6
}

/** 车辆标签躲开终点图钉，并留在地图里面（终点靠东时不往右边裁出去） */
function placeTruckTip() {
  const tip = truckMarker?.getTooltip()
  const el = tip?.getElement()
  const truckEl = truckMarker?.getElement()
  if (!tip || !el || !truckEl || !canvas.value) return
  const mapBox = canvas.value.getBoundingClientRect()
  const truckBox = truckEl.getBoundingClientRect()
  const dest = [...canvas.value.querySelectorAll('.tm-pin')].find((node) => node.textContent?.includes('终'))
  const destBox = dest?.getBoundingClientRect()
  const inside = (rect: DOMRect) =>
    rect.width > 0 &&
    rect.left >= mapBox.left + 4 &&
    rect.right <= mapBox.right - 4 &&
    rect.top >= mapBox.top + 4 &&
    rect.bottom <= mapBox.bottom - 4
  const order = [...TIP_SIDES]
  if (destBox) {
    const dx = destBox.left + destBox.width / 2 - (truckBox.left + truckBox.width / 2)
    const dy = destBox.top + destBox.height / 2 - (truckBox.top + truckBox.height / 2)
    const away = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'left' : 'right') : dy > 0 ? 'top' : 'bottom'
    order.sort((a, b) => Number(b.direction === away) - Number(a.direction === away))
  }
  for (const side of order) {
    for (let n = 1; n <= 5; n++) {
      tip.options.direction = side.direction
      tip.options.offset = L.point(side.step[0] * n, side.step[1] * n)
      tip.update()
      const rect = el.getBoundingClientRect()
      if (!inside(rect)) break
      if (!destBox || !boxesOverlap(rect, destBox)) return
    }
  }
}

/** 线太短放不下、或和车标标签/图钉/其他标签相撞时隐藏路线标签，优先级高的先占位 */
function layoutLabels() {
  const m = map.value
  if (!m || !canvas.value) return
  placeTruckTip()
  const taken: DOMRect[] = []
  canvas.value.querySelectorAll('.tm-truck-tip, .tm-pin, .tm-stop').forEach((el) => taken.push(el.getBoundingClientRect()))
  const overlaps = (a: DOMRect) => taken.some((b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)
  for (const item of [...pathLabels].sort((a, b) => b.priority - a.priority)) {
    const el = item.marker.getElement()?.querySelector<HTMLElement>('.tm-path-label')
    if (!el) continue
    const pts = item.path.map((p) => m.latLngToContainerPoint(ll(p)))
    let screen = 0
    for (let i = 1; i < pts.length; i++) screen += pts[i].distanceTo(pts[i - 1])
    el.style.visibility = 'hidden'
    if (screen < el.getBoundingClientRect().width * 0.8) continue
    const length = pathLength(item.path)
    for (const spot of LABEL_SPOTS) {
      const at = along(item.path, length * spot)
      if (!at) continue
      item.marker.setLatLng(ll(at.pos))
      const rect = el.getBoundingClientRect()
      if (!overlaps(rect)) {
        el.style.visibility = 'visible'
        taken.push(rect)
        break
      }
    }
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function reportTip(r: Report, kmh: number | null) {
  const speed = kmh === null ? '' : ` · 上一段均速 ${Math.round(kmh)} km/h`
  return `<b>${formatTime(r.time)}</b>${r.desc ? `<br/>${escapeHtml(r.desc)}` : ''}<br/>第 ${r.index + 1} 个上报点${speed}`
}

function draw() {
  const m = map.value
  if (!m) return
  layer?.remove()
  pathLabels = []
  truckMarker = null
  const g = L.layerGroup().addTo(m)
  layer = g
  const { segments, stops, departure, remaining } = model.value
  const rs = reports.value
  const o = props.origin
  const d = props.dest

  if (departure) {
    const kmh = departure.hours > 0 ? pathLength(departure.coords) / 1000 / departure.hours : 0
    const routeText = departure.estimated ? '推测路线' : ''
    casing(departure.coords, 9, g)
    L.polyline(departure.coords.map(ll), {
      color: speedColor(kmh),
      weight: 5,
      lineJoin: 'round',
      lineCap: 'round',
      interactive: true,
    })
      .bindTooltip(`${departedAt.value ? formatTime(departedAt.value) : '发运起点'} – ${formatTime(departure.to.time)}<br/>均速 ${Math.round(kmh)} km/h${routeText ? `<br/>${routeText}` : ''}`, { sticky: true })
      .addTo(g)
    if (routeText) pathLabel(departure.coords, routeText, 'tm-path-label--muted', 20, g)
  }

  const between = segments.map((s) => ({
    rawCoords: s.coords,
    coords: offsetPath(s.coords, ROUTE_LANE_OFFSET_M),
    kmh: s.kmh,
    estimated: s.estimated,
    tip: `${formatTime(s.from.time)} – ${formatTime(s.to.time)}<br/>均速 ${Math.round(s.kmh)} km/h`,
  }))
  for (const s of between) {
    casing(s.coords, 9, g)
    L.polyline(s.coords.map(ll), {
      color: speedColor(s.kmh),
      weight: 5,
      lineJoin: 'round',
      lineCap: 'round',
    })
      .bindTooltip(`${s.tip}${s.estimated ? '<br/>推测路线' : ''}`, { sticky: true })
      .addTo(g)
    if (s.estimated) pathLabel(s.coords, '推测路线', 'tm-path-label--muted', 20, g)
  }
  const junctions = between.map((s) => [0, pathLength(s.rawCoords)])
  for (let i = 1; i < between.length; i++) {
    const hits = routeIntersections(between[i - 1].rawCoords, between[i].rawCoords)
    junctions[i - 1].push(...hits.a)
    junctions[i].push(...hits.b)
  }
  const arrowLayer = L.layerGroup().addTo(g)
  const arrowMarkers: Array<{ marker: L.Marker; heading: number }> = []
  for (let i = 0; i < between.length; i++) {
    const s = between[i]
    const length = pathLength(s.rawCoords)
    if (length < RULES.minRouteM) continue
    for (const at of junctionArrowPositions(length, junctions[i])) {
      const a = along(s.coords, at)
      if (!a) continue
      const marker = L.marker(ll(a.pos), {
        interactive: false,
        keyboard: false,
        zIndexOffset: 650,
        icon: divIcon(
          `<div class="tm-arrow" style="transform:rotate(${a.heading}deg)"><svg viewBox="0 0 16 16"><path d="M8 1.5 14 14 8 11 2 14Z"/></svg></div>`,
          [16, 16],
          [8, 8],
        ),
      })
      arrowMarkers.push({ marker, heading: a.heading })
    }
  }
  function layoutArrows() {
    arrowLayer.clearLayers()
    const placed: Array<{ point: L.Point; heading: number }> = []
    for (const item of arrowMarkers) {
      const point = m!.latLngToContainerPoint(item.marker.getLatLng())
      const duplicate = placed.some((other) => {
        const headingDelta = Math.abs(((item.heading - other.heading + 540) % 360) - 180)
        return other.point.distanceTo(point) < 28 && headingDelta < 60
      })
      if (duplicate) continue
      arrowLayer.addLayer(item.marker)
      placed.push({ point, heading: item.heading })
    }
  }
  if (remaining) {
    casing(remaining.coords, 8, g)
    L.polyline(remaining.coords.map(ll), { color: MUTED, weight: 4, dashArray: '10 8', interactive: false }).addTo(g)
    const { remainingKm, eta } = model.value.stats
    const km = Math.round(remainingKm ?? remaining.distance / 1000)
    pathLabel(remaining.coords, eta ? `剩余 ${km} km · 预计 ${formatTime(eta)} 到达` : `剩余 ${km} km`, 'tm-path-label--eta', 1000, g)
  }

  const dots = L.layerGroup()
  const kmhAt = new Map(segments.map((s) => [s.to.index, s.kmh]))
  rs.forEach((r, i) => {
    if (i === rs.length - 1) return
    L.circleMarker(ll(r.pos), { radius: 4, color: '#fff', weight: 2, fillColor: '#334155', fillOpacity: 1 })
      .bindTooltip(reportTip(r, kmhAt.get(r.index) ?? null))
      .on('click', () => emit('select', r.index))
      .addTo(dots)
  })
  const syncDots = () => {
    if (m.getZoom() >= RULES.dotMinZoom) dots.addTo(g)
    else dots.remove()
    layoutArrows()
  }
  syncDots()
  m.off('zoomend', syncDotsHandler)
  syncDotsHandler = syncDots
  m.on('zoomend', syncDotsHandler)

  for (const s of stops) {
    const stopEndIndex = rs.findIndex((r) => r.index === s.to.index)
    const next = rs[stopEndIndex + 1]
    const nextText = next
      ? `<br/>后续上报：${formatTime(next.time)}${next.desc ? ` · ${escapeHtml(next.desc)}` : ''}`
      : ''
    L.marker(ll(s.pos), {
      zIndexOffset: 500,
      icon: divIcon(`<div class="tm-stop"><b>P</b><span>停留 ${formatHours(s.hours)}</span></div>`),
    })
      .bindTooltip(`<b>停留 ${formatHours(s.hours)}</b><br/>${formatTime(s.from.time)} – ${formatTime(s.to.time)}${nextText}`)
      .on('click', () => emit('select', s.from.index))
      .addTo(g)
  }

  if (o) {
    const tip = departedAt.value ? `<br/>${formatTime(departedAt.value)} 发车` : ''
    L.marker(ll([o.lng, o.lat]), { icon: pin('起', '#16a34a'), zIndexOffset: 1000 }).bindTooltip(`<b>${o.name}</b>${tip}`).addTo(g)
  }
  if (d) {
    const tip = props.arrived && lastReport.value ? `<br/>${formatTime(lastReport.value.time)} 已到达` : ''
    L.marker(ll([d.lng, d.lat]), { icon: pin('终', '#0f172a'), zIndexOffset: 1000 }).bindTooltip(`<b>${d.name}</b>${tip}`).addTo(g)
  }
  const last = lastReport.value
  if (last && !(props.arrived && d && distance(last.pos, [d.lng, d.lat]) < RULES.stopRadiusM)) {
    const lost = signalLost.value
    const ago = formatHours((currentTime.value - last.time) / 3600_000)
    const status = lost ? `<span class="tm-truck-tip__warn">${ago}未上报</span>` : `${ago}前上报`
    truckMarker = L.marker(ll(last.pos), { icon: truck(lost ? '#94a3b8' : BRAND, !lost && !props.arrived), zIndexOffset: 2000 })
      .bindTooltip(`<b>${props.plate || '车辆'}</b> · ${status}<br/>${formatTime(last.time)}${last.desc ? ` · ${last.desc}` : ''}`, {
        permanent: true,
        direction: 'left',
        offset: [-20, 0],
        className: 'tm-truck-tip',
      })
      .on('click', () => emit('select', last.index))
      .addTo(g)
  }

  drawActive()
  requestAnimationFrame(layoutLabels)
}
let syncDotsHandler: () => void = () => {}

function drawActive() {
  activeLayer?.remove()
  activeLayer = null
  const m = map.value
  const r = reports.value.find((x) => x.index === props.activeIndex)
  if (!m || !r || r === lastReport.value) return
  activeLayer = L.marker(ll(r.pos), { interactive: false, icon: divIcon('<div class="tm-active"></div>'), zIndexOffset: 1500 }).addTo(m)
}

function fit() {
  const m = map.value
  if (!m) return
  const pts: LngLat[] = reports.value.map((r) => r.pos)
  if (props.origin) pts.push([props.origin.lng, props.origin.lat])
  if (props.dest) pts.push([props.dest.lng, props.dest.lat])
  if (!pts.length) return
  const size = m.getSize()
  let [top, right, bottom, left] = props.fitPadding
  const minGap = 80
  if (left + right > size.x - minGap) {
    const scale = Math.max(0, size.x - minGap) / Math.max(1, left + right)
    left = Math.floor(left * scale)
    right = Math.floor(right * scale)
  }
  if (top + bottom > size.y - minGap) {
    const scale = Math.max(0, size.y - minGap) / Math.max(1, top + bottom)
    top = Math.floor(top * scale)
    bottom = Math.floor(bottom * scale)
  }
  m.fitBounds(L.latLngBounds(pts.map(ll)), { paddingTopLeft: [left, top], paddingBottomRight: [right, bottom], maxZoom: 11, animate: false })
}

function locate() {
  const m = map.value
  const r = reports.value.find((x) => x.index === props.activeIndex)
  if (!m || !r) return
  m.setView(ll(r.pos), Math.max(m.getZoom(), 10))
}

async function loadRoutes() {
  const run = ++routeRun
  const rs = reports.value
  const stored = new Map<string, RoutedPath | null>()
  const o = props.origin
  if (o && rs[0]?.route) stored.set(segmentKey([o.lng, o.lat], rs[0].pos), rs[0].route)
  for (let i = 1; i < rs.length; i++) {
    if (rs[i].route) stored.set(segmentKey(rs[i - 1].pos, rs[i].pos), rs[i].route)
  }
  routes.value = stored
  routeUnavailable.value = false

  const pair = remainingPair.value
  if (!pair) {
    routing.value = null
    return
  }
  routing.value = { done: 0, total: 1 }
  const result = await routePairs([pair], props.router, (done, total) => {
    if (run === routeRun) routing.value = { done, total }
  })
  if (run !== routeRun) return
  routes.value = new Map([...stored, ...result.routes])
  routeUnavailable.value = result.unavailable
  routing.value = null
}

const legend = [
  { cls: 'tm-lg-line', color: '#16a34a', text: `≥ ${RULES.fastKmh} km/h` },
  { cls: 'tm-lg-line', color: '#eab308', text: `${RULES.slowKmh}–${RULES.fastKmh} km/h` },
  { cls: 'tm-lg-line', color: '#ef4444', text: `< ${RULES.slowKmh} km/h` },
  { cls: 'tm-lg-stop', color: '', text: '停留点' },
  { cls: 'tm-lg-line tm-lg-line--dash', color: '', text: '剩余路线' },
]

onMounted(() => {
  if (!canvas.value) return
  const m = L.map(canvas.value, { zoomControl: false, zoomSnap: 0.25, zoomDelta: 0.5, attributionControl: true })
  L.control.zoom({ position: 'bottomright' }).addTo(m)
  const tiles = L.tileLayer('https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}', {
    subdomains: '1234',
    maxZoom: 18,
    attribution: '© 高德地图',
  }).addTo(m)
  tiles.once('load', () => (tileState.value = 'ok'))
  tiles.on('tileerror', () => {
    if (tileState.value === 'loading') tileState.value = 'error'
  })
  m.on('zoomend moveend', () => requestAnimationFrame(layoutLabels))
  map.value = m
  m.setView([34, 110], 4)
  fit()
  draw()
  emitStats()
  void loadRoutes().then(emitStats)
  resizeObserver = new ResizeObserver(() => m.invalidateSize())
  resizeObserver.observe(canvas.value)
})

onUnmounted(() => {
  resizeObserver?.disconnect()
  routeRun++
  map.value?.remove()
  map.value = null
})

watch(
  () => [props.tracks, props.origin, props.dest, props.arrived],
  async () => {
    lastStats = ''
    fit()
    await loadRoutes()
    emitStats()
  },
  { deep: true },
)
watch(model, draw)
watch(() => props.activeIndex, drawActive)

defineExpose({ fit, locate })
</script>

<template>
  <div class="track-map" :style="{ height: typeof height === 'number' ? `${height}px` : height }">
    <div ref="canvas" class="track-map__canvas"></div>
    <div class="track-map__status">
      <span v-if="tileState === 'loading'">正在加载底图…</span>
      <span v-else-if="tileState === 'error'" class="is-error">底图加载失败，轨迹仍可查看</span>
      <span v-if="routing">正在规划剩余路线</span>
      <span v-if="routeUnavailable" class="is-warn">剩余道路路线暂不可用，当前显示为直线连接</span>
      <span v-if="!reports.length">车辆尚未上报位置</span>
    </div>
    <ul class="track-map__legend">
      <li v-for="item in legend" :key="item.text">
        <i :class="item.cls" :style="item.color ? { '--c': item.color } : undefined">{{ item.cls === 'tm-lg-stop' ? 'P' : '' }}</i>
        {{ item.text }}
      </li>
    </ul>
  </div>
</template>

<style>
.track-map {
  position: relative;
  width: 100%;
  min-height: 320px;
  overflow: hidden;
  border-radius: 6px;
  background: #eef2f6;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;
}
.track-map__canvas {
  position: absolute;
  inset: 0;
  background: #eef2f6;
}
.track-map .leaflet-container {
  font: inherit;
}
.track-map .leaflet-tile-pane {
  filter: saturate(0.55) brightness(1.04);
}
.track-map .leaflet-control-attribution {
  font-size: 10px;
}
.track-map .tm-icon {
  background: none;
  border: 0;
}

.track-map__status {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 900;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  pointer-events: none;
}
.track-map__status span {
  font-size: 12px;
  color: #64748b;
  background: #fff;
  padding: 6px 10px;
  border-radius: 8px;
  box-shadow: 0 2px 10px rgb(15 23 42 / 0.1);
}
.track-map__status .is-error {
  color: #b91c1c;
}
.track-map__status .is-warn {
  color: #b45309;
}

.track-map__legend {
  position: absolute;
  right: 56px;
  bottom: 14px;
  z-index: 900;
  margin: 0;
  padding: 8px 12px;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(3, auto);
  gap: 6px 14px;
  font-size: 12px;
  color: #334155;
  background: rgb(255 255 255 / 0.96);
  border-radius: 10px;
  box-shadow: 0 2px 10px rgb(15 23 42 / 0.12);
}
.track-map__legend li {
  display: flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}
@media (max-width: 900px) {
  .track-map__legend {
    top: 12px;
    right: auto;
    bottom: auto;
    left: 12px;
  }
}
.tm-lg-line {
  width: 26px;
  height: 5px;
  border-radius: 3px;
  background: var(--c);
  box-shadow: 0 0 0 2px #fff, 0 0 0 3px #e2e8f0;
}
.tm-lg-line--dash {
  background: repeating-linear-gradient(90deg, #64748b 0 8px, transparent 8px 13px);
  box-shadow: none;
}
.tm-lg-stop {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: #f59e0b;
  color: #fff;
  font-style: normal;
  font-weight: 700;
  font-size: 12px;
  display: grid;
  place-items: center;
}

.tm-pin {
  width: 30px;
  height: 38px;
  position: relative;
  filter: drop-shadow(0 2px 3px rgb(0 0 0 / 0.3));
}
.tm-pin::before {
  content: '';
  position: absolute;
  inset: 0 0 8px;
  background: var(--c);
  border-radius: 50% 50% 50% 0;
  transform: rotate(-45deg) scale(0.85);
  border: 2px solid #fff;
}
.tm-pin span {
  position: absolute;
  inset: 0 0 8px;
  display: grid;
  place-items: center;
  color: #fff;
  font-weight: 700;
  font-size: 13px;
}

.tm-truck {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--c);
  border: 3px solid #fff;
  display: grid;
  place-items: center;
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.3);
  position: relative;
  box-sizing: border-box;
}
.tm-truck--pulse::before {
  content: '';
  position: absolute;
  inset: -3px;
  border-radius: 50%;
  background: var(--c);
  opacity: 0.35;
  animation: tm-pulse 2s ease-out infinite;
  z-index: -1;
}
@keyframes tm-pulse {
  to {
    transform: scale(2.4);
    opacity: 0;
  }
}

.tm-stop {
  display: flex;
  align-items: center;
  transform: translate(-13px, -13px);
  white-space: nowrap;
  filter: drop-shadow(0 1px 3px rgb(0 0 0 / 0.25));
  width: max-content;
}
.tm-stop b {
  width: 26px;
  height: 26px;
  box-sizing: border-box;
  border-radius: 8px;
  background: #f59e0b;
  border: 2px solid #fff;
  color: #fff;
  font-size: 13px;
  display: grid;
  place-items: center;
  position: relative;
  z-index: 1;
}
.tm-stop span {
  margin-left: -6px;
  padding: 3px 8px 3px 11px;
  background: #fff;
  border-radius: 0 6px 6px 0;
  font-size: 11px;
  font-weight: 600;
  color: #92400e;
}

.tm-arrow {
  width: 16px;
  height: 16px;
  filter: drop-shadow(0 1px 1px rgb(15 23 42 / 0.25));
}
.tm-arrow svg {
  display: block;
  width: 16px;
  height: 16px;
  fill: #0f172a;
  stroke: #fff;
  stroke-width: 1.5;
  stroke-linejoin: round;
}

.tm-path-label {
  transform: translate(-50%, -50%);
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
  padding: 4px 9px;
  border-radius: 999px;
  background: #fff;
  box-shadow: 0 2px 8px rgb(15 23 42 / 0.15);
  width: max-content;
}
.tm-path-label--muted {
  color: #475569;
  border: 1px dashed #94a3b8;
}
.tm-path-label--eta {
  color: #fff;
  background: #334155;
}

.tm-active {
  width: 30px;
  height: 30px;
  transform: translate(-15px, -15px);
  border-radius: 50%;
  border: 2px solid #2563eb;
  background: rgb(37 99 235 / 0.14);
  box-sizing: border-box;
}

.leaflet-tooltip.tm-truck-tip {
  font-size: 12px;
  color: #0f172a;
  background: #fff;
  border: 0;
  border-radius: 8px;
  box-shadow: 0 2px 10px rgb(15 23 42 / 0.2);
  padding: 6px 10px;
}
.tm-truck-tip__warn {
  color: #b45309;
  font-weight: 600;
}
</style>
