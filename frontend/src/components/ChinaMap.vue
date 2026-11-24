<script setup lang="ts">
/**
 * 运输地图（高德 JS API 2.0）
 *
 * 全国总览：浅色底图 + 高德 Loca 脉冲飞线（按距离抬升的平滑弧线）。
 * 运单详情：按回传点连线并放大到该线路。
 * 城市坐标库与高德同为 GCJ-02，可直接落点。
 * 未配置 VITE_AMAP_KEY 时只显示配置说明，不回退到手绘简图。
 */
import { nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { matchCityGeo } from '@/lib/china-map'
import { amapKey, loadAmap, type AMapDistrict, type AMapInstance, type AMapOverlay } from '@/lib/amap'

interface MapBubble {
  key: string
  name?: string
  lng: number | string
  lat: number | string
  count: number
  hideCount?: boolean
  tip?: string
  active?: boolean
  alert?: boolean
  alertCount?: number
}

interface MapTag {
  id: number
  name: string
  lng: number | string
  lat: number | string
  active?: boolean
}

interface MapLink {
  id: number
  points: Array<[number, number]>
  active?: boolean
  label?: string
  alert?: boolean
}

interface MapHub {
  key: string
  name: string
  lng: number | string
  lat: number | string
  tip?: string
}

interface LegendItem {
  color: string
  text: string
  kind?: 'line' | 'dot'
  dashed?: boolean
}

interface GeoPoint {
  label?: string
  text?: string
  lng?: number | string
  lat?: number | string
  tip?: string
  index?: number
}

/** 优化后轨迹：上报点（带速度） */
interface TrackPoint {
  lng: number
  lat: number
  speed?: number | null
  time?: string
  tip?: string
}

/** 优化后轨迹：相邻上报点之间的分段 */
interface SpeedSegment {
  path: Array<[number, number]>
  speed?: number | null
}

/** 停留点（连续上报间隔 ≥ 1 小时且位移很小） */
interface TrackStop {
  lng: number
  lat: number
  hours?: number
  tip?: string
}

/** 剩余路线（最后上报点 → 交付地，按道路规划） */
interface RemainRoute {
  path: Array<[number, number]>
  km?: number | null
  eta?: string
}

interface LngLat {
  lng: number
  lat: number
  label: string
  tip: string
  index?: number
}

const props = withDefaults(
  defineProps<{
    origin?: GeoPoint | null
    dest?: GeoPoint | null
    stops?: Array<GeoPoint>
    /** 已到达后的交付坐标。只用来画「到达」虚线，不是司机上报点。 */
    arrival?: GeoPoint | null
    cur?: GeoPoint | null
    active?: GeoPoint | null
    originLabel?: string
    destLabel?: string
    curLabel?: string
    provincesHL?: string[]
    mode?: 'transit' | 'history'
    fit?: boolean
    /** 当前详情标识；切换运单时即使线路长度相同也重新适配视野 */
    detailId?: number | null
    /** 适配视野时避让区域 [上, 下, 左, 右]，用于避开浮层面板 */
    fitAvoid?: number[] | null
    heat?: Record<string, number> | null
    bubbles?: MapBubble[]
    tags?: MapTag[]
    links?: MapLink[]
    hubs?: MapHub[]
    legend?: LegendItem[] | null
    routeAlert?: boolean
    /** 已到达或已完结：从最后上报点到交付坐标画「到达」虚线，不并入司机轨迹 */
    arrived?: boolean
    /** 优化后轨迹：只突出关键点、按车速着色、剩余路线 */
    optimized?: boolean
    tracks?: TrackPoint[]
    segments?: SpeedSegment[]
    stopPoints?: TrackStop[]
    remain?: RemainRoute | null
    height?: number | string
  }>(),
  {
    origin: null,
    dest: null,
    stops: () => [],
    arrival: null,
    cur: null,
    active: null,
    originLabel: '',
    destLabel: '',
    curLabel: '',
    provincesHL: () => [],
    mode: 'transit',
    fit: true,
    detailId: null,
    fitAvoid: null,
    heat: null,
    bubbles: () => [],
    tags: () => [],
    links: () => [],
    hubs: () => [],
    legend: null,
    routeAlert: false,
    arrived: false,
    optimized: false,
    tracks: () => [],
    segments: () => [],
    stopPoints: () => [],
    remain: null,
    height: 520,
  },
)

const emit = defineEmits<{
  select: [index: number]
  task: [id: number]
  province: [name: string]
  bubble: [key: string]
  hover: [id: number | null]
}>()

const root = ref<HTMLElement | null>(null)
const canvas = ref<HTMLElement | null>(null)
const missingKey = ref(false)
const loadError = ref('')
const ready = ref(false)
const hotId = ref<number | null>(null)

interface PulseFeature {
  distance?: number
  link?: { properties?: { id?: number; alert?: boolean } }
  properties?: { id?: number; alert?: boolean }
}

interface PulseLayer {
  setSource: (source: unknown) => void
  setStyle: (style: Record<string, unknown>) => void
  queryFeature: (pixel: number[]) => PulseFeature | null
}

interface LocaContainer {
  add: (layer: unknown) => void
  remove: (layer: unknown) => void
  destroy?: () => void
  animate: { start: () => void; stop?: () => void }
}

interface LocaNamespace {
  Container: new (opts: { map: AMapInstance }) => LocaContainer
  GeoJSONSource: new (opts: { data: unknown }) => unknown
  PulseLinkLayer: new (opts: Record<string, unknown>) => PulseLayer
}

let map: AMapInstance | null = null
let district: AMapDistrict | null = null
let districtKey = ''
let loca: LocaContainer | null = null
let pulseLayer: PulseLayer | null = null
let lines = new Map<number, AMapOverlay>()
let detailOverlays: AMapOverlay[] = []
/** 普通上报点：默认隐藏，地图放大到一定级别后显示 */
let rawDots: AMapOverlay[] = []
const RAW_DOT_MIN_ZOOM = 9
let overlayClicked = false
let viewKey = ''
let viewChanged = false
let lastActiveKey = ''
let resizeObserver: ResizeObserver | null = null
let drawFrame = 0
let moveFrame = 0
let hidden = false
let dirty = false

function boxSize() {
  const el = root.value
  if (!el) return { width: 0, height: 0 }
  const box = el.getBoundingClientRect()
  return { width: box.width, height: box.height }
}

function locaNs(): LocaNamespace | null {
  return (window as Window & { Loca?: LocaNamespace }).Loca ?? null
}

function resolvePoint(point: GeoPoint | null | undefined, fallbackLabel?: string): LngLat | null {
  if (!point) return null
  let lng = point.lng === undefined || point.lng === null ? undefined : Number(point.lng)
  let lat = point.lat === undefined || point.lat === null ? undefined : Number(point.lat)
  if (lng === undefined || lat === undefined || !Number.isFinite(lng) || !Number.isFinite(lat)) {
    const matched = matchCityGeo(point.text || point.label || fallbackLabel || '')
    if (matched) {
      lng = matched.geo[0]
      lat = matched.geo[1]
    }
  }
  if (lng === undefined || lat === undefined || !Number.isFinite(lng) || !Number.isFinite(lat)) return null
  return {
    lng,
    lat,
    label: point.label ?? fallbackLabel ?? '',
    tip: point.tip ?? '',
    index: point.index,
  }
}

function shortProvince(name: string): string {
  return name.replace(/维吾尔自治区|壮族自治区|回族自治区|特别行政区|自治区|省|市/g, '')
}

function arcPath(start: [number, number], end: [number, number]): Array<[number, number]> {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  const dist = Math.hypot(dx, dy)
  if (dist < 0.2) return [start, end]
  const lift = Math.min(2.4, dist * 0.16)
  const cx = (start[0] + end[0]) / 2 + (-dy / dist) * lift
  const cy = (start[1] + end[1]) / 2 + (dx / dist) * lift
  const pts: Array<[number, number]> = []
  const steps = 32
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const u = 1 - t
    pts.push([u * u * start[0] + 2 * u * t * cx + t * t * end[0], u * u * start[1] + 2 * u * t * cy + t * t * end[1]])
  }
  return pts
}

function markerBox(html: string): string {
  return `<div style="position:relative;width:0;height:0">${html}</div>`
}

function circle(color: string, size: number): string {
  return `<div style="position:absolute;left:0;top:0;width:${size}px;height:${size}px;margin-left:-${size / 2}px;margin-top:-${size / 2}px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 1px 4px rgba(15,23,42,.28)"></div>`
}

function bubbleHtml(bubble: MapBubble): string {
  const count = Math.max(1, Number(bubble.count) || 1)
  const alertCount = Math.max(0, Number(bubble.alertCount) || 0)
  const allAlert = alertCount > 0 && (bubble.hideCount || alertCount >= count)
  const dotColor = allAlert ? '#d03050' : bubble.active ? '#f0a020' : '#1890ff'
  const dot = `<span style="position:absolute;left:0;top:0;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;background:${dotColor};box-shadow:0 0 0 2px #fff"></span>`
  if (bubble.hideCount) return markerBox(dot)
  const numColor = alertCount > 0 ? '#d03050' : '#1890ff'
  const nameColor = bubble.active ? '#f0a020' : '#2d3033'
  const label = bubble.name
    ? `<span style="position:absolute;left:8px;top:0;transform:translateY(-50%);white-space:nowrap;font:500 12px/1.2 -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;color:${nameColor};text-shadow:0 0 2px #fff,0 0 3px #fff,1px 0 #fff,-1px 0 #fff,0 1px #fff,0 -1px #fff">${bubble.name}<span style="margin-left:4px;font-weight:600;color:${numColor}">${count}</span></span>`
    : ''
  return markerBox(`${dot}${label}`)
}

function featureProps(feat: PulseFeature | null | undefined) {
  return feat?.properties ?? feat?.link?.properties
}

function applyPulseStyle() {
  if (!pulseLayer) return
  const hot = hotId.value
  const blue = props.mode === 'history' ? '54,156,253' : '24,144,255'
  pulseLayer.setStyle({
    unit: 'px',
    dash: [16, 0, 16, 0],
    lineWidth: (_index: number, feat: PulseFeature) => {
      const id = featureProps(feat)?.id
      if (hot != null && id !== hot) return [0.8, 1.2]
      return [1.5, 3]
    },
    height: (_index: number, feat: PulseFeature) => Math.max(50000, (feat.distance || 0) / 2.8),
    smoothSteps: 50,
    speed: 18,
    flowLength: 90,
    lineColors: (_index: number, feat: PulseFeature) => {
      const meta = featureProps(feat)
      const dim = hot != null && meta?.id !== hot
      if (meta?.alert) {
        return dim
          ? ['rgba(208,48,80,0.04)', 'rgba(208,48,80,0.22)']
          : ['rgba(208,48,80,0.12)', 'rgba(208,48,80,0.95)']
      }
      return dim
        ? [`rgba(${blue},0.04)`, `rgba(${blue},0.18)`]
        : [`rgba(${blue},0.05)`, `rgba(${blue},0.92)`]
    },
    maxHeightScale: 0.42,
    headColor: 'rgba(255,255,255,0.95)',
    trailColor: 'rgba(255,255,255,0)',
  })
}

function applyHot() {
  applyPulseStyle()
  lines.forEach((line, id) => {
    const hot = hotId.value != null && id === hotId.value
    const alert = Boolean(line.getExtData()?.alert)
    const dim = hotId.value != null && !hot
    line.setOptions({
      strokeOpacity: dim ? 0.12 : alert ? 0.95 : 0.88,
      strokeWeight: hot ? 6 : alert ? 4 : 3,
      zIndex: hot ? 80 : alert ? 62 : 50,
    })
  })
}

function pixelOf(pixel: unknown): [number, number] | null {
  if (!pixel || typeof pixel !== 'object') return null
  const point = pixel as { x?: number; y?: number; toArray?: () => number[] }
  const values = point.toArray ? point.toArray() : [point.x, point.y]
  const x = Number(values[0])
  const y = Number(values[1])
  return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null
}

function linkAt(pixel: unknown): number | null {
  const arr = pixelOf(pixel)
  if (!arr || !pulseLayer) return null
  try {
    const id = Number(featureProps(pulseLayer.queryFeature(arr))?.id)
    return Number.isFinite(id) ? id : null
  } catch {
    return null
  }
}

function highlight(id: number | null) {
  hotId.value = id
  applyHot()
}

function districtStyles() {
  const heat = props.heat
  const showHeat = Boolean(heat && Object.keys(heat).length)
  const highlighted = new Set(props.provincesHL ?? [])
  const max = showHeat && heat ? Math.max(0, ...Object.values(heat)) : 0
  return {
    'nation-stroke': '#999999',
    'coastline-stroke': '#999999',
    'province-stroke': 'rgba(148,163,184,.85)',
    fill: (feature: { NAME_CHN?: string }) => {
      const name = shortProvince(String(feature?.NAME_CHN ?? ''))
      if (highlighted.has(name)) return 'rgba(240,160,32,.28)'
      if (!showHeat || !heat || !max) return 'rgba(255,255,255,0)'
      const count = heat[name] || 0
      if (!count) return 'rgba(255,255,255,0)'
      return `rgba(240,160,32,${(0.14 + (count / max) * 0.36).toFixed(2)})`
    },
  }
}

/** 省界图层代价很高（全国边界解析），仅在热度或高亮省份变化时更新 */
function paintDistrict(AMap: Awaited<ReturnType<typeof loadAmap>>) {
  if (!map || !AMap.DistrictLayer) return
  const key = `${JSON.stringify(props.heat ?? {})}|${(props.provincesHL ?? []).join(',')}`
  if (district) {
    if (key === districtKey) return
    if (district.setStyles) {
      district.setStyles(districtStyles())
      districtKey = key
      return
    }
    district.setMap(null)
    district = null
  }
  district = new AMap.DistrictLayer.Country({
    zIndex: 4,
    SOC: 'CHN',
    depth: 1,
    styles: districtStyles(),
  })
  district.setMap(map)
  districtKey = key
}

function addLine(
  AMap: Awaited<ReturnType<typeof loadAmap>>,
  path: Array<[number, number]>,
  opts: { id?: number; alert?: boolean; weight?: number; color?: string; halo?: string; dashed?: boolean },
) {
  if (!map || path.length < 2) return null
  const alert = Boolean(opts.alert)
  const weight = opts.weight ?? (alert ? 4 : 3)
  const color = opts.color ?? (alert ? '#d03050' : props.mode === 'history' ? '#369cfd' : '#1890ff')
  const halo = opts.halo ?? (alert ? 'rgba(208, 48, 80, 0.25)' : 'rgba(24, 144, 255, 0.4)')
  const dash = opts.dashed ? { strokeStyle: 'dashed' as const, strokeDasharray: [10, 8] } : {}
  if (halo !== 'transparent') {
    map.add(
      new AMap.Polyline({
        path,
        strokeColor: halo,
        strokeWeight: weight + 6,
        strokeOpacity: 0.85,
        lineJoin: 'round',
        lineCap: 'round',
        zIndex: 40,
        bubble: true,
        ...dash,
      }),
    )
  }
  const line = new AMap.Polyline({
    path,
    strokeColor: color,
    strokeWeight: weight,
    strokeOpacity: 0.95,
    lineJoin: 'round',
    lineCap: 'round',
    cursor: opts.id == null ? 'default' : 'pointer',
    zIndex: alert ? 62 : 50,
    extData: { id: opts.id, alert },
    ...dash,
  })
  if (opts.id != null) {
    const id = opts.id
    line.on('click', () => {
      overlayClicked = true
      emit('task', id)
    })
    line.on('mouseover', () => {
      hotId.value = id
      applyHot()
      emit('hover', id)
    })
    line.on('mouseout', () => {
      if (hotId.value === id) {
        hotId.value = null
        applyHot()
        emit('hover', null)
      }
    })
    lines.set(id, line)
  }
  map.add(line)
  if (props.fit) detailOverlays.push(line)
  return line
}

function addMarker(
  AMap: Awaited<ReturnType<typeof loadAmap>>,
  position: [number, number],
  content: string,
  opts: { title?: string; zIndex?: number; clickable?: boolean; onClick?: () => void },
) {
  if (!map) return
  const marker = new AMap.Marker({
    position,
    content,
    anchor: 'center',
    offset: new AMap.Pixel(0, 0),
    zIndex: opts.zIndex ?? 70,
    title: opts.title ?? '',
    cursor: opts.onClick ? 'pointer' : 'default',
    clickable: opts.clickable !== false,
  })
  if (opts.onClick) {
    marker.on('click', () => {
      overlayClicked = true
      opts.onClick?.()
    })
  }
  map.add(marker)
  if (props.fit) detailOverlays.push(marker)
}

function clearPulse() {
  if (pulseLayer && loca) loca.remove(pulseLayer)
  pulseLayer = null
}

function paintPulse(links: MapLink[]) {
  const Loca = locaNs()
  if (!Loca || !map) return false
  if (!loca) loca = new Loca.Container({ map })
  const features = links
    .map((link) => {
      const pts = (link.points || [])
        .map(([lng, lat]) => [Number(lng), Number(lat)] as [number, number])
        .filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat))
      if (pts.length < 2) return null
      return {
        type: 'Feature',
        properties: { id: link.id, alert: Boolean(link.alert) },
        geometry: { type: 'LineString', coordinates: [pts[0], pts[pts.length - 1]] },
      }
    })
    .filter((item) => item !== null)
  if (!features.length) {
    clearPulse()
    return true
  }
  // 复用图层：只换数据源，避免每次刷新重建 Loca 渲染对象
  if (!pulseLayer) {
    pulseLayer = new Loca.PulseLinkLayer({
      zIndex: 120,
      opacity: 1,
      visible: true,
      zooms: [2, 22],
      depth: true,
    })
    pulseLayer.setSource(new Loca.GeoJSONSource({ data: { type: 'FeatureCollection', features } }))
    applyPulseStyle()
    loca.add(pulseLayer)
    loca.animate.start()
    return true
  }
  pulseLayer.setSource(new Loca.GeoJSONSource({ data: { type: 'FeatureCollection', features } }))
  applyPulseStyle()
  return true
}

function paintOverview(AMap: Awaited<ReturnType<typeof loadAmap>>) {
  const linked = paintPulse(props.links)
  if (!linked) {
    for (const link of props.links) {
      const pts = (link.points || [])
        .map(([lng, lat]) => [Number(lng), Number(lat)] as [number, number])
        .filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat))
      if (pts.length < 2) continue
      addLine(AMap, arcPath(pts[0], pts[pts.length - 1]), { id: link.id, alert: link.alert })
    }
  }
  for (const hub of props.hubs) {
    const lng = Number(hub.lng)
    const lat = Number(hub.lat)
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    addMarker(
      AMap,
      [lng, lat],
      markerBox(
        `${circle('#1890ff', 10)}<div style="position:absolute;left:50%;top:-18px;transform:translateX(-50%);white-space:nowrap;font:600 12px/1 sans-serif;color:#087ae3;text-shadow:0 0 3px #fff,0 0 3px #fff">${hub.name}</div>`,
      ),
      { title: hub.tip, zIndex: 40, clickable: false },
    )
  }
  for (const bubble of props.bubbles) {
    const lng = Number(bubble.lng)
    const lat = Number(bubble.lat)
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    addMarker(AMap, [lng, lat], bubbleHtml(bubble), {
      title: bubble.tip,
      zIndex: 90,
      onClick: () => emit('bubble', bubble.key),
    })
  }
  for (const tag of props.tags) {
    const lng = Number(tag.lng)
    const lat = Number(tag.lat)
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    addMarker(
      AMap,
      [lng, lat],
      markerBox(
        `<div style="position:absolute;left:50%;bottom:8px;transform:translateX(-50%);padding:2px 6px;border-radius:4px;background:#fff;border:1px solid #1890ff;color:#087ae3;font:600 11px/16px sans-serif;white-space:nowrap">${tag.name}</div>`,
      ),
      { zIndex: 88, onClick: () => emit('task', tag.id) },
    )
  }
}

function paintDetail(AMap: Awaited<ReturnType<typeof loadAmap>>) {
  const origin = resolvePoint(props.origin, props.originLabel)
  const dest = resolvePoint(props.dest, props.destLabel)
  const stops = (props.stops ?? [])
    .map((stop) => resolvePoint(stop, stop.label))
    .filter((item): item is LngLat => item !== null)
  const cur = resolvePoint(props.cur, props.curLabel)
  const arrival = resolvePoint(props.arrival, '到达')
  const traveled: Array<[number, number]> = []
  if (origin) traveled.push([origin.lng, origin.lat])
  stops.forEach((stop) => traveled.push([stop.lng, stop.lat]))
  if (cur) traveled.push([cur.lng, cur.lat])
  const tail = traveled[traveled.length - 1]
  if (props.arrived && arrival && stops.length) {
    const from = traveled[traveled.length - 1]!
    const dist = Math.hypot(arrival.lng - from[0], arrival.lat - from[1])
    if (dist > 0.002) {
      traveled.push([arrival.lng, arrival.lat])
    }
  }
  addLine(AMap, traveled, { color: '#1890ff', halo: 'rgba(24, 144, 255, 0.4)', weight: 4 })
  if (!props.arrived && dest && tail) {
    const remain: Array<[number, number]> = [tail, [dest.lng, dest.lat]]
    const dist = Math.hypot(dest.lng - tail[0], dest.lat - tail[1])
    if (dist > 0.02) addLine(AMap, remain, { color: '#999999', halo: 'transparent', dashed: true, weight: 3 })
  }
  if (arrival) {
    addMarker(AMap, [arrival.lng, arrival.lat], endpointTag('#8a8f99', '到达'), {
      title: arrival.tip || '到达',
      zIndex: 130,
      clickable: false,
    })
  }

  if (origin) {
    addMarker(AMap, [origin.lng, origin.lat], labeledDot('#18a058', origin.label, 'top'), { title: origin.tip || origin.label, zIndex: 100 })
  }
  stops.forEach((stop, index) => {
    const isLast = index === stops.length - 1
    if (isLast && props.arrived) {
      addMarker(AMap, [stop.lng, stop.lat], lastReportMarker(), {
        title: stop.tip || '最后上报',
        zIndex: 160,
        clickable: false,
      })
      return
    }
    const latest = isLast && props.routeAlert
    const size = latest ? 20 : isLast ? 16 : 10
    const color = latest ? '#d03050' : '#1890ff'
    const html = latest
      ? `${circle(color, size)}<div class="cmap-latest__ring"></div>`
      : circle(color, size)
    addMarker(AMap, [stop.lng, stop.lat], markerBox(html), {
      title: stop.tip,
      zIndex: latest ? 110 : 96,
      onClick: stop.index === undefined ? undefined : () => emit('select', stop.index as number),
    })
  })
  const active = resolvePoint(props.active, '')
  if (active) {
    addMarker(
      AMap,
      [active.lng, active.lat],
      markerBox(
        `<div class="cmap-active"><div class="cmap-active__ring"></div></div>`,
      ),
      { zIndex: 120, clickable: false },
    )
  }
  if (dest && !(props.arrived && arrival)) {
    addMarker(AMap, [dest.lng, dest.lat], labeledDot('#f0a020', dest.label, 'bottom'), { title: dest.tip || dest.label, zIndex: 100 })
  }
}

function endpointTag(color: string, label: string): string {
  return markerBox(
    `${circle(color, 22)}<div style="position:absolute;left:0;top:-32px;transform:translateX(-50%);padding:5px 10px;border-radius:4px;background:#fff;border:1px solid ${color};color:${color};font:700 14px/20px 'PingFang SC',sans-serif;white-space:nowrap;box-shadow:0 1px 6px rgba(15,23,42,.16)">${label}</div>`,
  )
}

/** 车速配色：≥50 顺畅（绿）、30–50 缓行（黄）、<30 拥堵/慢行（红），无速度数据用蓝色 */
function speedColor(speed?: number | null): string {
  if (speed === null || speed === undefined || !Number.isFinite(Number(speed))) return '#1890ff'
  const value = Number(speed)
  if (value >= 50) return '#16a34a'
  if (value >= 30) return '#eab308'
  return '#ef4444'
}

function bearing(from: [number, number], to: [number, number]): number {
  return (Math.atan2(to[0] - from[0], to[1] - from[1]) * 180) / Math.PI
}

function arrowHtml(deg: number): string {
  return `<div style="position:relative;width:0;height:0"><div style="position:absolute;left:-7px;top:-7px;width:14px;height:14px;transform:rotate(${Math.round(deg)}deg)"><svg viewBox="0 0 14 14" width="14" height="14"><path d="M7 0.8 L12.2 12.2 L7 9.6 L1.8 12.2 Z" fill="#ffffff" stroke="rgba(15,23,42,0.5)" stroke-width="1"/></svg></div></div>`
}

function stopHtml(hours?: number): string {
  const label = hours && hours >= 0.5 ? `停留 ${Math.round(hours)} h` : '停留'
  return `<div style="position:relative;width:0;height:0"><div style="position:absolute;left:-13px;top:-13px;display:flex;align-items:center;filter:drop-shadow(0 1px 3px rgba(15,23,42,.28))"><span style="width:26px;height:26px;border-radius:8px;background:#f59e0b;border:2px solid #fff;color:#fff;font:700 13px/22px 'PingFang SC',sans-serif;text-align:center">P</span><span style="margin-left:-6px;padding:3px 8px 3px 11px;background:#fff;border-radius:0 6px 6px 0;color:#92400e;font:600 11px/16px 'PingFang SC',sans-serif;white-space:nowrap">${label}</span></div></div>`
}

function truckHtml(): string {
  const svg =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h11v9H3z"></path><path d="M14 9h4l3 3v3h-7"></path><circle cx="7" cy="17" r="1.6"></circle><circle cx="17" cy="17" r="1.6"></circle></svg>'
  return markerBox(
    `<div class="cmap-truck__ring"></div><div style="position:absolute;left:-17px;top:-17px;width:34px;height:34px;border-radius:50%;background:#1890ff;border:3px solid #fff;display:grid;place-items:center;box-shadow:0 2px 8px rgba(15,23,42,.3)">${svg}</div>`,
  )
}

function remainLabelHtml(km?: number | null, eta?: string): string {
  const parts: string[] = []
  if (km !== null && km !== undefined && Number.isFinite(Number(km))) {
    const value = Number(km)
    parts.push(`剩余 ${value >= 10 ? Math.round(value) : value.toFixed(1)} km`)
  }
  if (eta) parts.push(`预计 ${eta}`)
  const text = parts.join(' · ') || '剩余路线'
  return markerBox(
    `<div style="position:absolute;left:0;top:0;transform:translate(-50%,-50%);white-space:nowrap;font:600 12px/18px 'PingFang SC',sans-serif;padding:4px 10px;border-radius:999px;background:#334155;color:#fff;box-shadow:0 2px 8px rgba(15,23,42,.18)">${text}</div>`,
  )
}

function addRawDot(AMap: Awaited<ReturnType<typeof loadAmap>>, position: [number, number]) {
  if (!map) return
  const dot = new AMap.Marker({
    position,
    content:
      '<div style="width:7px;height:7px;margin:-3.5px 0 0 -3.5px;border-radius:50%;background:#1890ff;border:1px solid #fff;box-shadow:0 0 2px rgba(15,23,42,.35)"></div>',
    anchor: 'center',
    offset: new AMap.Pixel(0, 0),
    zIndex: 80,
    clickable: false,
  })
  map.add(dot)
  rawDots.push(dot)
}

/** 普通上报点只在放大地图后显示，避免全国视野下点太密 */
function toggleRawDots() {
  if (!map) return
  const zoom = Number(map.getZoom?.() ?? 0)
  const visible = zoom >= RAW_DOT_MIN_ZOOM
  for (const dot of rawDots) {
    if (visible) dot.show?.()
    else dot.hide?.()
  }
}

/**
 * 优化后轨迹：
 * 1) 只突出起点、终点、当前车辆、停留点；普通上报点缩小、放大后才显示
 * 2) 相邻上报点之间按驾车路线贴合道路
 * 3) 当前位置到终点画剩余路线并标注里程与预计到达
 * 4) 已行驶分段按车速着色，并加方向箭头
 */
function paintOptimizedDetail(AMap: Awaited<ReturnType<typeof loadAmap>>) {
  const origin = resolvePoint(props.origin, props.originLabel)
  const dest = resolvePoint(props.dest, props.destLabel)
  const arrival = resolvePoint(props.arrival, '到达')
  const tracks = props.tracks ?? []
  const last = tracks[tracks.length - 1]

  for (const segment of props.segments ?? []) {
    const path = segment.path
    if (!Array.isArray(path) || path.length < 2) continue
    addLine(AMap, path, { color: speedColor(segment.speed), halo: 'transparent', weight: 4 })
    const midIndex = Math.floor(path.length / 2)
    const mid = path[midIndex]
    if (mid) {
      const deg = bearing(path[Math.max(0, midIndex - 1)], path[Math.min(path.length - 1, midIndex + 1)])
      addMarker(AMap, mid, arrowHtml(deg), { zIndex: 90, clickable: false })
    }
  }

  const remain = props.remain
  if (remain && Array.isArray(remain.path) && remain.path.length > 1) {
    addLine(AMap, remain.path, { color: '#64748b', halo: 'transparent', dashed: true, weight: 3 })
    const mid = remain.path[Math.floor(remain.path.length / 2)]
    if (mid) addMarker(AMap, mid, remainLabelHtml(remain.km, remain.eta), { zIndex: 93, clickable: false })
  }

  if (origin) {
    addMarker(AMap, [origin.lng, origin.lat], labeledDot('#18a058', origin.label, 'top'), {
      title: origin.tip || origin.label,
      zIndex: 100,
    })
  }
  if (dest && !(props.arrived && arrival)) {
    addMarker(AMap, [dest.lng, dest.lat], labeledDot('#f0a020', dest.label, 'bottom'), {
      title: dest.tip || dest.label,
      zIndex: 100,
    })
  }
  if (arrival) {
    addMarker(AMap, [arrival.lng, arrival.lat], endpointTag('#8a8f99', '到达'), {
      title: arrival.tip || '到达',
      zIndex: 130,
      clickable: false,
    })
  }
  for (const stop of props.stopPoints ?? []) {
    addMarker(AMap, [stop.lng, stop.lat], stopHtml(stop.hours), {
      title: stop.tip || '停留点',
      zIndex: 150,
      clickable: false,
    })
  }
  if (last) {
    if (props.arrived) {
      addMarker(AMap, [last.lng, last.lat], lastReportMarker(), {
        title: last.tip || '最后上报',
        zIndex: 160,
        clickable: false,
      })
    } else {
      addMarker(AMap, [last.lng, last.lat], truckHtml(), {
        title: last.tip || '当前车辆',
        zIndex: 160,
        clickable: false,
      })
    }
  }

  rawDots = []
  tracks.forEach((point) => addRawDot(AMap, [point.lng, point.lat]))
  toggleRawDots()
}

function lastReportMarker(): string {
  return markerBox(
    `${circle('#1890ff', 20)}<div style="position:absolute;left:0;top:0;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:2px solid #1890ff;box-shadow:0 0 0 4px rgba(24,144,255,.18)"></div><div style="position:absolute;left:0;top:-38px;transform:translateX(-50%);padding:3px 8px;border-radius:4px;background:#1890ff;color:#fff;font:700 12px/18px 'PingFang SC',sans-serif;white-space:nowrap;box-shadow:0 2px 8px rgba(15,23,42,.2)">最后上报</div>`,
  )
}

function labeledDot(color: string, label: string, place: 'top' | 'bottom'): string {
  const textTop = place === 'top' ? '-22px' : '12px'
  return markerBox(
    `${circle(color, 14)}<div style="position:absolute;left:50%;top:${textTop};transform:translateX(-50%);white-space:nowrap;font:600 12px/1 sans-serif;color:#2d3033;text-shadow:0 0 3px #fff,0 0 3px #fff">${label}</div>`,
  )
}

function syncView() {
  if (!map) return
  const avoid = (props.fitAvoid ?? [36, 36, 36, 48]).join(',')
  const routeKey = [
    ...[props.origin, props.dest, props.cur, props.arrival, ...(props.stops ?? [])].map((point) =>
      point ? `${point.lng ?? ''},${point.lat ?? ''},${point.text ?? point.label ?? ''}` : '',
    ),
    ...(props.tracks ?? []).map((point) => `${point.lng},${point.lat},${point.time ?? ''}`),
  ].join('|')
  const key = props.fit
    ? `d:${props.detailId ?? ''}:${avoid}:${props.routeAlert}:${routeKey}`
    : `o:${props.links.map((link) => `${link.id}:${link.alert ? 1 : 0}`).join(',')}:${props.bubbles.map((item) => item.key).join(',')}`
  if (key === viewKey) return
  viewKey = key
  viewChanged = true
  map.setPitch?.(props.fit ? 0 : 42, true)
  map.setRotation?.(0, true)
  if (props.fit) {
    if (detailOverlays.length) {
      map.setFitView(detailOverlays, false, props.fitAvoid ?? [36, 36, 36, 48], 11)
    } else {
      map.setZoomAndCenter(4.4, [104.2, 36.2], true)
    }
  } else if (props.links.length || props.bubbles.length) {
    map.setFitView(null, false, props.fitAvoid ?? [36, 36, 36, 48], 6.5)
  } else {
    map.setZoomAndCenter(4.4, [104.2, 36.2], true)
  }
}

/** 点击位置记录后，把地图定位到该上报点（首次打开仍自适应全局线路） */
function focusActive(force = false) {
  if (!map || !props.fit) return
  const point = resolvePoint(props.active, '')
  if (!point) {
    lastActiveKey = ''
    return
  }
  const key = `${point.lng},${point.lat}`
  if (!force && key === lastActiveKey) return
  lastActiveKey = key
  const zoom = Math.max(Number(map.getZoom?.() ?? 6), 10)
  map.setZoomAndCenter(zoom, [point.lng, point.lat], false)
}

function draw() {
  if (!map) return
  const { width, height } = boxSize()
  if (hidden || width < 2 || height < 2) {
    dirty = true
    return
  }
  const AMap = (window as Window & { AMap?: Awaited<ReturnType<typeof loadAmap>> }).AMap
  if (!AMap) return
  dirty = false
  lines = new Map()
  detailOverlays = []
  rawDots = []
  const existing = (map.getAllOverlays?.() ?? []).filter((overlay) => overlay !== district)
  if (existing.length) map.remove(existing)
  paintDistrict(AMap)
  if (props.fit) {
    clearPulse()
    if (props.optimized) paintOptimizedDetail(AMap)
    else paintDetail(AMap)
  } else {
    paintOverview(AMap)
  }
  applyHot()
  viewChanged = false
  syncView()
  if (!viewChanged) focusActive()
}

function onMapClick(event: { pixel?: unknown }) {
  if (overlayClicked) {
    overlayClicked = false
    return
  }
  const id = linkAt(event.pixel)
  if (id != null) {
    emit('task', id)
    return
  }
  if (props.fit || !district?.getDistrictByContainerPos || !event.pixel) return
  const hit = district.getDistrictByContainerPos(event.pixel)
  const raw = hit?.NAME_CHN || hit?.NAME || ''
  if (!raw) return
  emit('province', shortProvince(raw))
}

function onMapMove(event: { pixel?: unknown }) {
  if (hidden || props.fit || !pulseLayer) return
  const pixel = event.pixel
  if (moveFrame) return
  moveFrame = requestAnimationFrame(() => {
    moveFrame = 0
    if (hidden) return
    const id = linkAt(pixel)
    if (id === hotId.value) return
    hotId.value = id
    applyHot()
    emit('hover', id)
  })
}

function pauseMap() {
  hidden = true
  loca?.animate.stop?.()
}

function resumeMap(left = 8) {
  hidden = false
  nextTick(() => {
    requestAnimationFrame(() => {
      const { width, height } = boxSize()
      if (width < 2 || height < 2) {
        if (left > 0) resumeMap(left - 1)
        return
      }
      map?.resize()
      if (dirty) draw()
      loca?.animate.start()
    })
  })
}

async function boot() {
  if (!amapKey()) {
    missingKey.value = true
    return
  }
  try {
    const AMap = await loadAmap()
    if (!canvas.value) return
    map = new AMap.Map(canvas.value, {
      zoom: 4.4,
      center: [104.2, 36.2],
      mapStyle: 'amap://styles/whitesmoke',
      viewMode: '3D',
      pitch: 42,
      showBuildingBlock: false,
      zooms: [3.4, 18],
    })
    if (AMap.ToolBar) map.addControl(new AMap.ToolBar({ position: 'RT' }))
    if (AMap.Scale) map.addControl(new AMap.Scale({ position: 'RB' }))
    map.on('click', onMapClick)
    map.on('mousemove', onMapMove)
    map.on('zoomend', toggleRawDots)
    ready.value = true
    draw()
    resizeObserver = new ResizeObserver(() => {
      if (hidden) return
      const { width, height } = boxSize()
      if (width < 2 || height < 2) return
      map?.resize()
    })
    if (root.value) resizeObserver.observe(root.value)
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '高德地图加载失败'
  }
}

function render() {
  draw()
}

/** 同一帧内的多次数据变化合并成一次重绘 */
function scheduleDraw() {
  if (drawFrame) return
  drawFrame = requestAnimationFrame(() => {
    drawFrame = 0
    if (ready.value) draw()
  })
}

onMounted(boot)
onActivated(resumeMap)
onDeactivated(pauseMap)
onUnmounted(() => {
  if (drawFrame) cancelAnimationFrame(drawFrame)
  if (moveFrame) cancelAnimationFrame(moveFrame)
  drawFrame = 0
  moveFrame = 0
  resizeObserver?.disconnect()
  clearPulse()
  loca?.destroy?.()
  loca = null
  map?.destroy()
  map = null
})

watch(
  () => [
    props.origin,
    props.dest,
    props.stops,
    props.cur,
    props.active,
    props.provincesHL,
    props.mode,
    props.fit,
    props.detailId,
    props.fitAvoid,
    props.heat,
    props.bubbles,
    props.tags,
    props.links,
    props.hubs,
    props.routeAlert,
    props.arrived,
    props.arrival,
    props.optimized,
    props.tracks,
    props.segments,
    props.stopPoints,
    props.remain,
  ],
  () => {
    scheduleDraw()
  },
  { deep: true },
)

defineExpose({ render, highlight, locate: () => focusActive(true) })
</script>

<template>
  <div
    ref="root"
    class="china-map"
    :style="{ height: typeof height === 'number' ? `${height}px` : height }"
  >
    <div ref="canvas" class="china-map__canvas"></div>

    <div v-if="missingKey || loadError" class="china-map__mask">
      <b>{{ missingKey ? '还没接上高德地图' : '高德地图没有加载成功' }}</b>
      <p v-if="missingKey">
        在 <code>frontend/.env</code> 填写 <code>VITE_AMAP_KEY</code> 和
        <code>VITE_AMAP_SECURITY_JS_CODE</code>，保存后重启前端。Key 在高德开放平台创建「Web端(JS API)」应用时获取。
      </p>
      <p v-else>{{ loadError }}</p>
    </div>

    <div v-if="ready && legend?.length" class="mp-legend">
      <span v-for="item in legend" :key="item.text">
        <i
          class="lg"
          :class="{ 'lg-bar': item.kind === 'line', 'lg-dash': item.dashed }"
          :style="
            item.dashed
              ? { background: `repeating-linear-gradient(90deg, ${item.color} 0 6px, transparent 6px 10px)` }
              : { background: item.color }
          "
        ></i>
        {{ item.text }}
      </span>
    </div>
  </div>
</template>

<style>
.china-map {
  position: relative;
  width: 100%;
  min-height: 320px;
  background: #f5f6fb;
  border-radius: 6px;
  overflow: hidden;
}

.china-map__canvas {
  width: 100%;
  height: 100%;
}

/* 最新上报点：呼吸光圈 */
.cmap-latest__ring {
  position: absolute;
  left: 0;
  top: 0;
  width: 42px;
  height: 42px;
  margin: -21px 0 0 -21px;
  border-radius: 50%;
  background: rgba(245, 34, 45, 0.16);
  animation: cmap-latest-pulse 1.8s ease-out infinite;
  pointer-events: none;
}

@keyframes cmap-latest-pulse {
  0% {
    transform: scale(0.55);
    opacity: 0.95;
  }
  70% {
    transform: scale(1.2);
    opacity: 0;
  }
  100% {
    transform: scale(1.2);
    opacity: 0;
  }
}

/* 当前车辆：蓝色脉冲光圈 */
.cmap-truck__ring {
  position: absolute;
  left: 0;
  top: 0;
  width: 48px;
  height: 48px;
  margin: -24px 0 0 -24px;
  border-radius: 50%;
  background: rgba(24, 144, 255, 0.22);
  animation: cmap-truck-pulse 2s ease-out infinite;
  pointer-events: none;
}

@keyframes cmap-truck-pulse {
  0% {
    transform: scale(0.6);
    opacity: 0.9;
  }
  100% {
    transform: scale(1.7);
    opacity: 0;
  }
}

/* 选中的上报点：放大光圈 + 中心点 */
.cmap-active {
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  pointer-events: none;
}

.cmap-active__ring {
  position: absolute;
  left: 0;
  top: 0;
  width: 46px;
  height: 46px;
  margin: -23px 0 0 -23px;
  border-radius: 50%;
  border: 2px solid #1890ff;
  background: rgba(24, 144, 255, 0.14);
  box-shadow: 0 0 0 4px rgba(24, 144, 255, 0.12);
  animation: cmap-active-pulse 1.6s ease-out infinite;
}

@keyframes cmap-active-pulse {
  0% {
    transform: scale(0.9);
    opacity: 1;
  }
  70% {
    transform: scale(1.25);
    opacity: 0.35;
  }
  100% {
    transform: scale(1.25);
    opacity: 0.35;
  }
}

.china-map__mask {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px;
  text-align: center;
  background: rgba(244, 247, 251, 0.94);
  color: #2d3033;
}

.china-map__mask b {
  font-size: 15px;
  color: #2d3033;
}

.china-map__mask p {
  max-width: 460px;
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
}

.china-map__mask code {
  padding: 0 4px;
  border-radius: 3px;
  background: #eeeeee;
  font-size: 12px;
}

.china-map .mp-legend {
  position: absolute;
  left: 14px;
  bottom: 12px;
  z-index: 3;
  max-width: calc(100% - 28px);
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 8px 12px 8px 10px;
  font-size: 12px;
  color: #2d3033;
  background: rgba(255, 255, 255, 0.96);
  border: 1px solid #eeeeee;
  border-left: 3px solid #1890ff;
  border-radius: 10px;
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.08);
  flex-wrap: wrap;
}

.china-map .mp-legend .lg {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  margin-right: 6px;
  vertical-align: -1px;
}

.china-map .mp-legend .lg-bar {
  width: 26px;
  height: 4px;
  border-radius: 2px;
  vertical-align: 2px;
}

.china-map .mp-legend .lg-dash {
  width: 28px;
  border-radius: 0;
  background-color: transparent;
}

</style>
