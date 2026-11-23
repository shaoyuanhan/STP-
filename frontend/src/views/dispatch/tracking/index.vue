<script setup lang="ts">
/**
 * 运输监控
 * 版式与 1.0 Demo 一致：左侧运单 dock（在途/历史页签）+ 地图 + 浮层运单卡片。
 * 点击左侧运单即加载该单轨迹并在图上展示，运输完成运单同样支持轨迹回看。
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import type { SelectOption } from 'naive-ui'
import { useRoute, useRouter } from 'vue-router'
import { listCarriers } from '@/services/carriers'
import { getTrackingCounts, getTrackingTask, listTrackingTasks } from '@/services/tracking'
import type { TrackingTask, TrackingTaskDetail, TransportTrack } from '@/types/api'
import { matchCityGeo } from '@/lib/china-map'
import { fetchDrivingPath } from '@/lib/amapRoute'
import { dateShort, datetime, formatPhone, parseDate } from '@/utils/format'
import ChinaMap from '@/components/ChinaMap.vue'
import TrackMap, { type TrackStats } from '@/components/TrackMap.vue'
import StatusTag from '@/components/StatusTag.vue'

type Scope = 'transit' | 'history'

interface TrackPoint {
  lng: number
  lat: number
  speed: number | null
  time: string
  tip: string
}

interface TrackSegment {
  path: Array<[number, number]>
  speed: number | null
  gap: boolean
  /** 相邻两点的时间间隔（小时），用于均速与停留统计 */
  hours: number
  gapHours?: number
}

interface StopPoint {
  lng: number
  lat: number
  hours: number
  tip: string
}

/** 相邻上报间隔超过该值视为定位缺失段（设备离线/无上报） */
const GAP_HOURS = 3
/** 路段短于该距离不做路线规划，直接用直线，减少请求 */
const SNAP_MIN_KM = 0.8

const PAGE_SIZES = [10, 20, 50, 100]
const DEFAULT_SIZE = 20
const TRACK_FIT_PADDING: [number, number, number, number] = [64, 220, 72, 660]

const route = useRoute()
const router = useRouter()

function queryText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function queryId(value: unknown): number | null {
  const num = Number(value)
  return Number.isInteger(num) && num > 0 ? num : null
}

function pageSizeOf(value: unknown): number {
  const num = queryId(value)
  return num != null && PAGE_SIZES.includes(num) ? num : DEFAULT_SIZE
}

const scope = ref<Scope>(route.query.scope === 'history' ? 'history' : 'transit')
const page = ref(queryId(route.query.page) ?? 1)
const size = ref(pageSizeOf(route.query.size))
const total = ref(0)
// 页签角标：两视角按当前筛选条件分别计数，不随分页变化
const scopeCounts = ref({ transit: 0, history: 0 })
const loading = ref(false)
const error = ref('')
const rows = ref<TrackingTask[]>([])
const selectedId = ref<number | null>(null)
const detail = ref<TrackingTaskDetail | null>(null)

const draft = reactive({
  task_no: queryText(route.query.task_no),
  apply_no: queryText(route.query.apply_no),
  customer_name: queryText(route.query.customer_name),
  vin: queryText(route.query.vin),
  carrier_id: queryId(route.query.carrier_id),
})
const applied = reactive({ ...draft })
const hasFilterValues = computed(() =>
  [draft, applied].some((filters) =>
    Boolean(filters.task_no || filters.apply_no || filters.customer_name || filters.vin || filters.carrier_id != null),
  ),
)
const carrierOptions = ref<SelectOption[]>([])

// 筛选区收起/展开：收起时仅显示任务单号/发运申请单号/VIN，已填值不丢失；深链带回展开区条件时初始展开
const filterExpanded = ref(Boolean(draft.customer_name || draft.carrier_id != null))

async function loadCarrierOptions() {
  try {
    const first = await listCarriers({ page: 1, size: 100 })
    const carriers = [...(first.list ?? [])]
    const pageCount = Math.ceil(Number(first.total ?? 0) / 100)
    if (pageCount > 1) {
      const pages = await Promise.all(
        Array.from({ length: pageCount - 1 }, (_, index) =>
          listCarriers({ page: index + 2, size: 100 }),
        ),
      )
      pages.forEach((result) => carriers.push(...(result.list ?? [])))
    }
    carrierOptions.value = carriers.map((carrier) => ({
      label: carrier.carrier_name,
      value: carrier.id,
    }))
  } catch {
    carrierOptions.value = []
  }
}

const isHistory = computed(() => scope.value === 'history')
const selected = computed(() => rows.value.find((row) => row.id === selectedId.value) ?? null)

function placeOf(text?: string | null) {
  const hit = matchCityGeo(String(text ?? ''))
  if (!hit) return null
  return {
    lng: hit.geo[0],
    lat: hit.geo[1],
    text: hit.city,
    label: hit.city,
    tip: String(text ?? hit.city),
  }
}

function shortPlace(text?: string | null): string {
  const hit = matchCityGeo(String(text ?? ''))
  if (hit) return hit.city
  const raw = String(text ?? '').trim()
  return raw ? raw.slice(0, 10) : '—'
}

const origin = computed(() => placeOf(selected.value?.ship_location))
const dest = computed(() => placeOf(selected.value?.delivery_address))
/** 交付地坐标：优先 CRM 下发经纬度，缺失时用城市坐标 */
const destCoord = computed<[number, number] | null>(() => {
  const task = detail.value?.task as
    | { end_longitude?: number | string | null; end_latitude?: number | string | null }
    | undefined
  const lng = task?.end_longitude == null || task.end_longitude === '' ? Number.NaN : Number(task.end_longitude)
  const lat = task?.end_latitude == null || task.end_latitude === '' ? Number.NaN : Number(task.end_latitude)
  if (Number.isFinite(lng) && Number.isFinite(lat)) return [lng, lat]
  if (dest.value) return [Number(dest.value.lng), Number(dest.value.lat)]
  return null
})
const arrived = computed(() => {
  const status = selected.value?.status
  return isHistory.value || status === 'ARRIVED' || status === 'FINISHED'
})

/** 到达时间之后的位置回传视为司机到达位置，用来替换交付终点。不另开接口。 */
const arrivalReport = computed(() => {
  const tracks = detail.value?.tracks ?? []
  const arriveAt = detail.value?.task?.arrive_time
  if (!arriveAt) return null
  const later = tracks.filter((track) => track.report_time && String(track.report_time) >= String(arriveAt))
  return later[later.length - 1] ?? null
})

const reportedTracks = computed(() => {
  const tracks = detail.value?.tracks ?? []
  const endpointId = arrivalReport.value?.id
  if (endpointId == null) return tracks
  return tracks.filter((track) => track.id !== endpointId)
})

/** 已上报轨迹点（时间升序，带车速），用于按车速着色与普通上报点展示 */
const trackPoints = computed<TrackPoint[]>(() =>
  reportedTracks.value
    .map((track: TransportTrack) => {
      const speed = track.speed === null || track.speed === undefined || track.speed === ''
        ? null
        : Number(track.speed)
      return {
        lng: track.longitude == null ? Number.NaN : Number(track.longitude),
        lat: track.latitude == null ? Number.NaN : Number(track.latitude),
        speed: speed !== null && Number.isFinite(speed) ? speed : null,
        time: String(track.report_time ?? ''),
        tip: track.location_desc || track.report_time || '',
      }
    })
    .filter((point) => Number.isFinite(point.lng) && Number.isFinite(point.lat)),
)

function hoursBetween(from: string, to: string): number {
  const start = parseDate(from)?.getTime()
  const end = parseDate(to)?.getTime()
  if (start == null || end == null) return 0
  return Math.max(0, (end - start) / 3_600_000)
}

function haversineKm(from: [number, number], to: [number, number]): number {
  const rad = Math.PI / 180
  const dLat = (to[1] - from[1]) * rad
  const dLng = (to[0] - from[0]) * rad
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(from[1] * rad) * Math.cos(to[1] * rad) * Math.sin(dLng / 2) ** 2
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)))
}

function pathKm(path: Array<[number, number]>): number {
  let total = 0
  for (let i = 0; i < path.length - 1; i++) total += haversineKm(path[i], path[i + 1])
  return total
}

function segmentSpeed(from: TrackPoint, to: TrackPoint): number | null {
  const values = [from.speed, to.speed].filter(
    (value): value is number => value !== null && Number.isFinite(value),
  )
  if (!values.length) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

/** 停留点：连续上报间隔 ≥ 1 小时且位移 ≤ 5 km（不含定位缺失段） */
function inferStops(points: TrackPoint[]): StopPoint[] {
  const result: StopPoint[] = []
  let index = 0
  while (index < points.length - 1) {
    let hours = 0
    let end = index
    let cursor = index
    while (cursor < points.length - 1) {
      const gap = hoursBetween(points[cursor].time, points[cursor + 1].time)
      const distance = haversineKm(
        [points[cursor].lng, points[cursor].lat],
        [points[cursor + 1].lng, points[cursor + 1].lat],
      )
      if (gap >= 1 && gap < GAP_HOURS && distance <= 5) {
        hours += gap
        end = cursor + 1
        cursor += 1
      } else {
        break
      }
    }
    if (hours >= 1) {
      const point = points[end]
      result.push({
        lng: point.lng,
        lat: point.lat,
        hours: Math.round(hours * 10) / 10,
        tip: `${point.tip || '停留点'} · 停留约 ${Math.round(hours)} 小时`,
      })
      index = end
    } else {
      index += 1
    }
  }
  return result
}

const stopPoints = computed(() => inferStops(trackPoints.value))

const trackSegments = ref<TrackSegment[]>([])
const remainRoute = ref<{ path: Array<[number, number]>; km: number; eta: string } | null>(null)
const routePlanning = ref(false)
let routeToken = 0

/** 逐段请求驾车路线：贴路、剩余路线与预计到达；切换运单时丢弃过期结果 */
async function planRoutes() {
  const token = ++routeToken
  const points = trackPoints.value
  const segments: TrackSegment[] = []
  for (let index = 0; index < points.length - 1; index++) {
    const from = points[index]
    const to = points[index + 1]
    const gapHours = hoursBetween(from.time, to.time)
    const gap = gapHours >= GAP_HOURS
    segments.push({
      path: [
        [from.lng, from.lat],
        [to.lng, to.lat],
      ],
      speed: segmentSpeed(from, to),
      gap,
      hours: gapHours,
      gapHours: gap ? gapHours : undefined,
    })
  }
  trackSegments.value = segments
  remainRoute.value = null

  const snapTargets = segments.filter(
    (segment) => !segment.gap && haversineKm(segment.path[0], segment.path[1]) >= SNAP_MIN_KM,
  )
  routePlanning.value = snapTargets.length > 0
  if (snapTargets.length) {
    let cursor = 0
    const worker = async () => {
      while (cursor < snapTargets.length) {
        const segment = snapTargets[cursor]
        cursor += 1
        const result = await fetchDrivingPath(segment.path[0], segment.path[segment.path.length - 1])
        if (token !== routeToken) return
        if (result) segment.path = result.path
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, snapTargets.length) }, worker))
    if (token !== routeToken) return
    trackSegments.value = segments.map((segment) => ({ ...segment }))
  }
  routePlanning.value = false

  if (!arrived.value) {
    const lastPoint = points[points.length - 1]
    const destination = destCoord.value
    if (lastPoint && destination) {
      const result = await fetchDrivingPath([lastPoint.lng, lastPoint.lat], destination)
      if (token !== routeToken) return
      if (result) {
        remainRoute.value = {
          path: result.path,
          km: result.km,
          eta: dateShort(new Date(Date.now() + result.minutes * 60_000)),
        }
      }
    }
  }
}

const arrival = computed(() => {
  if (!arrived.value) return null
  const report = arrivalReport.value
  const reportLng = report?.longitude == null ? null : Number(report.longitude)
  const reportLat = report?.latitude == null ? null : Number(report.latitude)
  if (reportLng != null && reportLat != null && Number.isFinite(reportLng) && Number.isFinite(reportLat)) {
    return {
      lng: reportLng,
      lat: reportLat,
      label: '到达',
      tip: report?.location_desc || '到达',
    }
  }
  const task = detail.value?.task as { end_longitude?: number | string | null; end_latitude?: number | string | null } | undefined
  const lng = task?.end_longitude == null ? null : Number(task.end_longitude)
  const lat = task?.end_latitude == null ? null : Number(task.end_latitude)
  if (lng != null && lat != null && Number.isFinite(lng) && Number.isFinite(lat)) {
    return { lng, lat, label: '到达', tip: '交付地点' }
  }
  return dest.value ? { ...dest.value, label: '到达', tip: selected.value?.delivery_address || '交付地点' } : null
})
const hasRoute = computed(() => Boolean(origin.value || dest.value || trackPoints.value.length))
const trackStats = ref<TrackStats | null>(null)
function onTrackStats(stats: TrackStats) {
  if (JSON.stringify(trackStats.value) === JSON.stringify(stats)) return
  trackStats.value = stats
}
function coordOf(value: number | string | null | undefined): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}
const trackOrigin = computed(() => {
  const task = detail.value?.task as { start_longitude?: number | string | null; start_latitude?: number | string | null } | undefined
  const lng = coordOf(task?.start_longitude)
  const lat = coordOf(task?.start_latitude)
  const name = selected.value?.ship_location || origin.value?.tip || '起点'
  if (lng != null && lat != null) return { name, lng, lat }
  if (!origin.value) return null
  return { name, lng: Number(origin.value.lng), lat: Number(origin.value.lat) }
})
const trackDest = computed(() => {
  const name = (arrived.value ? arrivalPlace.value : selected.value?.delivery_address) || dest.value?.tip || '终点'
  if (arrived.value && arrival.value) {
    return { name, lng: Number(arrival.value.lng), lat: Number(arrival.value.lat) }
  }
  if (!destCoord.value) return null
  return { name, lng: destCoord.value[0], lat: destCoord.value[1] }
})
const fitAvoid = [48, 72, 48, 80]
const legend = computed<Array<{ color: string; text: string; kind?: 'line' | 'dot'; dashed?: boolean }>>(() => {
  const items: Array<{ color: string; text: string; kind?: 'line' | 'dot'; dashed?: boolean }> = [
    { color: '#16a34a', text: '≥ 50 km/h', kind: 'line' },
    { color: '#eab308', text: '30–50 km/h', kind: 'line' },
    { color: '#ef4444', text: '< 30 km/h', kind: 'line' },
    { color: '#1890ff', text: '速度未知', kind: 'line' },
    { color: '#f59e0b', text: '停留点', kind: 'dot' },
    { color: '#94a3b8', text: '定位缺失', kind: 'line', dashed: true },
  ]
  if (!arrived.value) items.push({ color: '#64748b', text: '剩余路线', kind: 'line', dashed: true })
  return items
})
const arrivalTask = computed(() => detail.value?.task)
const latestReport = computed(() => {
  const tracks = detail.value?.tracks ?? []
  return tracks[tracks.length - 1] ?? selected.value?.latest_track ?? null
})
const latestPlace = computed(() => latestReport.value?.location_desc || '—')
const driverText = computed(() => {
  const row = arrivalTask.value ?? selected.value
  if (!row?.driver_name) return '暂无司机信息'
  const phone = 'driver_phone' in row ? row.driver_phone : undefined
  return phone ? `${row.driver_name} · ${formatPhone(phone)}` : row.driver_name
})
const arrivalPlace = computed(() => {
  return arrivalReport.value?.location_desc
    || arrivalTask.value?.delivery_address
    || selected.value?.delivery_address
    || '—'
})
/** 浮层车辆 VIN（一车一单），客户名称在列表卡片展示 */
const vinText = computed(() => arrivalTask.value?.vins || selected.value?.vins || '—')

const stopCount = computed(() => trackStats.value?.stopCount ?? stopPoints.value.length)
const stopHours = computed(() =>
  trackStats.value ? Math.round(trackStats.value.stopHours) : Math.round(stopPoints.value.reduce((sum, point) => sum + point.hours, 0)),
)

const trackedKm = computed(() =>
  trackSegments.value.reduce((sum, segment) => (segment.gap ? sum : sum + pathKm(segment.path)), 0),
)
const traveledHours = computed(() =>
  trackSegments.value.reduce((sum, segment) => (segment.gap ? sum : sum + segment.hours), 0),
)
const avgSpeed = computed(() => {
  if (trackStats.value) return trackStats.value.avgMovingKmh == null ? null : Math.round(trackStats.value.avgMovingKmh)
  if (!traveledHours.value) return null
  return Math.round((trackedKm.value / traveledHours.value) * 10) / 10
})

const plannedTotalKm = computed(() => {
  const mileage = Number(selected.value?.mileage)
  return Number.isFinite(mileage) && mileage > 0 ? mileage : null
})
const remainKm = computed(() => {
  if (trackStats.value) return trackStats.value.remainingKm
  if (arrived.value) return 0
  return remainRoute.value?.km ?? null
})
const traveledKm = computed(() => {
  if (trackStats.value) return trackStats.value.travelledKm
  const total = plannedTotalKm.value
  const remain = remainKm.value
  if (total !== null && remain !== null) return Math.max(total - remain, 0)
  return trackedKm.value
})
const totalKm = computed(() => {
  if (plannedTotalKm.value !== null) return plannedTotalKm.value
  const remain = remainKm.value
  return remain !== null ? traveledKm.value + remain : trackedKm.value
})
const progressPct = computed(() => {
  const total = totalKm.value
  if (!total) return 0
  return Math.min(100, Math.max(0, (traveledKm.value / total) * 100))
})

function kmText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const num = Number(value)
  return `${num >= 10 ? Math.round(num) : num.toFixed(1)} km`
}

function agoText(value: unknown): string {
  const time = parseDate(value)?.getTime()
  if (time == null) return '—'
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60_000))
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.round(hours / 24)} 天前`
}

const etaText = computed(() => {
  if (arrived.value) return dateShort(arrivalTask.value?.arrive_time ?? selected.value?.arrive_time)
  if (trackStats.value) return trackStats.value.eta ? dateShort(new Date(trackStats.value.eta)) : '—'
  if (routePlanning.value) return '规划中…'
  return remainRoute.value?.eta ?? '—'
})
const lastReportAgo = computed(() => agoText(latestReport.value?.report_time))

let listToken = 0
let detailToken = 0

function reload() {
  void loadList()
}

/** 页签角标：两视角按当前筛选条件分别计数，与列表同口径 */
async function loadScopeCounts() {
  try {
    scopeCounts.value = await getTrackingCounts({
      task_no: applied.task_no || undefined,
      apply_no: applied.apply_no || undefined,
      customer_name: applied.customer_name || undefined,
      vin: applied.vin || undefined,
      carrier_id: applied.carrier_id ?? undefined,
    })
  } catch {
    // 计数失败保留旧值，不影响列表
  }
}

async function loadList() {
  void loadScopeCounts()
  const token = ++listToken
  loading.value = true
  error.value = ''
  try {
    const result = await listTrackingTasks({
      scope: scope.value,
      page: page.value,
      size: size.value,
      task_no: applied.task_no || undefined,
      apply_no: applied.apply_no || undefined,
      customer_name: applied.customer_name || undefined,
      vin: applied.vin || undefined,
      carrier_id: applied.carrier_id ?? undefined,
    })
    if (token !== listToken) return
    rows.value = result?.list ?? []
    total.value = Number(result?.total ?? 0)
    // 仅保留用户已点选且仍在当前页的运单；切换视角 / 筛选后不自动选中，地图恢复默认视野
    if (!rows.value.some((row) => row.id === selectedId.value)) {
      selectedId.value = null
    }
    if (selectedId.value != null) await loadDetail(selectedId.value)
    else detail.value = null
  } catch (e) {
    if (token !== listToken) return
    rows.value = []
    total.value = 0
    selectedId.value = null
    detail.value = null
    error.value = e instanceof Error ? e.message : '运单加载失败'
  } finally {
    if (token === listToken) loading.value = false
  }
}

async function loadDetail(id: number) {
  const token = ++detailToken
  if (detail.value?.task?.id !== id) detail.value = null
  try {
    const result = await getTrackingTask(id)
    if (token !== detailToken) return
    detail.value = result
  } catch {
    if (token !== detailToken) return
    detail.value = null
  }
}

/** 筛选条件与页码写入 URL，刷新、分享链接、前进后退均可还原现场 */
function syncQuery() {
  const query: Record<string, string> = {}
  if (scope.value === 'history') query.scope = 'history'
  if (page.value > 1) query.page = String(page.value)
  if (size.value !== DEFAULT_SIZE) query.size = String(size.value)
  if (applied.task_no) query.task_no = applied.task_no
  if (applied.apply_no) query.apply_no = applied.apply_no
  if (applied.customer_name) query.customer_name = applied.customer_name
  if (applied.vin) query.vin = applied.vin
  if (applied.carrier_id != null) query.carrier_id = String(applied.carrier_id)
  void router.replace({ query })
}

function search() {
  applied.task_no = draft.task_no.trim()
  applied.apply_no = draft.apply_no.trim()
  applied.customer_name = draft.customer_name.trim()
  applied.vin = draft.vin.trim()
  applied.carrier_id = draft.carrier_id
  if (page.value !== 1) {
    page.value = 1
    return
  }
  void loadList()
  syncQuery()
}

function reset() {
  draft.task_no = ''
  draft.apply_no = ''
  draft.customer_name = ''
  draft.vin = ''
  draft.carrier_id = null
  search()
}

/** 切换每页条数：回到第 1 页重载（页码变化时由 page watcher 触发） */
function onSizeChange(next: number) {
  size.value = next
  if (page.value !== 1) {
    page.value = 1
  } else {
    void loadList()
    syncQuery()
  }
}

function switchScope(next: Scope) {
  if (scope.value === next) return
  scope.value = next
  selectedId.value = null
  detail.value = null
  if (page.value !== 1) {
    page.value = 1
    return
  }
  void loadList()
  syncQuery()
}

function pick(row: TrackingTask) {
  selectedId.value = row.id
  void loadDetail(row.id)
}

/** 取消选择：清空地图轨迹 */
function clearSelection() {
  selectedId.value = null
  detail.value = null
}

watch(
  () => route.query,
  (q) => {
    const nextScope: Scope = q.scope === 'history' ? 'history' : 'transit'
    const nextPage = queryId(q.page) ?? 1
    const nextSize = pageSizeOf(q.size)
    const next = {
      task_no: queryText(q.task_no),
      apply_no: queryText(q.apply_no),
      customer_name: queryText(q.customer_name),
      vin: queryText(q.vin),
      carrier_id: queryId(q.carrier_id),
    }
    const unchanged =
      nextScope === scope.value &&
      nextPage === page.value &&
      nextSize === size.value &&
      next.task_no === applied.task_no &&
      next.apply_no === applied.apply_no &&
      next.customer_name === applied.customer_name &&
      next.vin === applied.vin &&
      next.carrier_id === applied.carrier_id
    if (unchanged) return
    scope.value = nextScope
    size.value = nextSize
    Object.assign(applied, next)
    Object.assign(draft, next)
    selectedId.value = null
    detail.value = null
    if (page.value !== nextPage) {
      page.value = nextPage
    } else {
      void loadList()
    }
  },
)

watch(page, () => {
  void loadList()
  syncQuery()
})

/** 历史路段由后端随上报保存；TrackMap 仅按需规划剩余路线 */
watch(selectedId, () => {
  trackStats.value = null
})

onMounted(() => {
  void loadCarrierOptions()
  void loadList()
})
</script>

<template>
  <div class="stp-page track">
    <header class="stp-page__header">
      <h1 class="stp-page__title">运输监控</h1>
      <n-button :loading="loading" @click="reload">刷新列表</n-button>
    </header>

    <n-card class="query-card" :bordered="false">
      <div class="query-bar">
        <div class="query-fields">
          <label class="query-item">
            <span>任务单号</span>
            <n-input
              v-model:value="draft.task_no"
              clearable
              :input-props="{ autocomplete: 'off' }"
              placeholder="请输入任务单号"
              @keydown.enter="search"
            />
          </label>
          <label class="query-item">
            <span>发运申请单号</span>
            <n-input
              v-model:value="draft.apply_no"
              clearable
              :input-props="{ autocomplete: 'off' }"
              placeholder="请输入发运申请单号"
              @keydown.enter="search"
            />
          </label>
          <label class="query-item">
            <span>VIN</span>
            <n-input
              v-model:value="draft.vin"
              clearable
              :input-props="{ autocomplete: 'off' }"
              placeholder="请输入VIN"
              @keydown.enter="search"
            />
          </label>
          <label v-show="filterExpanded" class="query-item">
            <span>客户名称</span>
            <n-input
              v-model:value="draft.customer_name"
              clearable
              :input-props="{ autocomplete: 'off' }"
              placeholder="请输入客户名称"
              @keydown.enter="search"
            />
          </label>
          <label v-show="filterExpanded" class="query-item">
            <span>承运商</span>
            <n-select
              v-model:value="draft.carrier_id"
              clearable
              filterable
              :options="carrierOptions"
              :input-props="{ autocomplete: 'off' }"
              placeholder="请选择承运商"
            />
          </label>
        </div>
        <div class="query-buttons">
          <n-button type="primary" quaternary @click="filterExpanded = !filterExpanded">
            {{ filterExpanded ? '收起' : '展开' }}
            <span class="query-card__caret" :class="{ 'is-open': filterExpanded }" aria-hidden="true">▾</span>
          </n-button>
          <n-button type="primary" quaternary :disabled="!hasFilterValues" @click="reset">重置</n-button>
          <n-button type="primary" @click="search">查询</n-button>
        </div>
      </div>
    </n-card>

    <section class="stage">
      <TrackMap
        v-if="selected"
        class="stage__map"
        :tracks="detail?.tracks ?? []"
        :origin="trackOrigin"
        :dest="trackDest"
        :departed-at="detail?.task?.ship_time ?? selected.ship_time ?? null"
        :arrived="arrived"
        :plate="latestReport?.transport_no || ''"
        :fit-padding="TRACK_FIT_PADDING"
        height="100%"
        @stats="onTrackStats"
      />
      <ChinaMap
        v-else
        class="stage__map"
        :mode="scope"
        :fit="false"
        height="100%"
      />

      <aside v-if="selected" class="info">
        <div class="info__bar">
          <div class="info__caption"><i />{{ trackStats?.signalLost ? '信号异常' : arrived ? '司机到达' : '在途详情' }}</div>
          <div class="info__actions">
            <button type="button" class="info__icon" title="关闭" aria-label="关闭" @click="clearSelection">×</button>
          </div>
        </div>
        <div class="info__head">
          <b><span class="info__task-label">任务单号：</span>{{ selected.task_no }}</b>
          <StatusTag type="task" :value="selected.status" />
        </div>
        <p class="info__vins" :title="vinText"><span>VIN：</span>{{ vinText }}</p>

        <div class="info__stats">
          <div class="info__progress" role="progressbar" :aria-valuenow="Math.round(progressPct)" aria-valuemin="0" aria-valuemax="100">
            <span :style="{ width: `${progressPct}%` }"></span>
          </div>
          <div class="info__kv">
            <div><span>已行驶</span><b>{{ kmText(traveledKm) }}</b></div>
            <div><span>剩余</span><b>{{ arrived ? '0 km' : kmText(remainKm) }}</b></div>
            <div><span>{{ arrived ? '到达时间' : '预计到达' }}</span><b>{{ etaText }}</b></div>
          </div>
          <div class="info__kv info__kv--sub">
            <div><span>行驶均速</span><b>{{ avgSpeed === null ? '—' : `${avgSpeed} km/h` }}</b></div>
            <div><span>停留</span><b>{{ stopCount }} 次 · {{ stopHours }} h</b></div>
            <div><span>最后上报</span><b>{{ lastReportAgo }}</b></div>
          </div>
          <p v-if="routePlanning" class="info__planning">正在按道路规划轨迹…</p>
        </div>

        <dl class="info__grid">
          <div>
            <dt>司机</dt>
            <dd :title="driverText">{{ driverText }}</dd>
          </div>
          <div v-if="arrived">
            <dt>到达时间</dt>
            <dd>{{ datetime(arrivalTask?.arrive_time || selected.arrive_time) }}</dd>
          </div>
          <div v-else>
            <dt>上报时间</dt>
            <dd>{{ datetime(latestReport?.report_time) }}</dd>
          </div>
        </dl>
        <div class="info__route">
          <p><i class="tag tag--start">起</i><span>{{ selected.ship_location || '—' }}</span></p>
          <p><i class="tag tag--end">终</i><span>{{ arrived ? arrivalPlace : (selected.delivery_address || '—') }}</span></p>
        </div>
        <div class="info__loc">
          <span>{{ arrived ? '到达位置' : '最新位置' }}</span>
          <b>{{ arrived ? arrivalPlace : latestPlace }}</b>
        </div>
      </aside>

      <aside class="dock">
        <div class="dock__head">
          <div class="dock__tabs" role="tablist">
            <button
              type="button"
              role="tab"
              :aria-selected="!isHistory"
              :class="{ 'is-on': !isHistory }"
              @click="switchScope('transit')"
            >
              在途运单
              <em>{{ scopeCounts.transit }}</em>
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="isHistory"
              :class="{ 'is-on': isHistory }"
              @click="switchScope('history')"
            >
              运输完成运单
              <em>{{ scopeCounts.history }}</em>
            </button>
          </div>
          <button
            v-if="selectedId != null"
            type="button"
            class="dock__cancel"
            @click="clearSelection"
          >
            取消选择
          </button>
        </div>

        <div class="dock__list">
          <p v-if="error" class="dock__empty">{{ error }}</p>
          <p v-else-if="loading" class="dock__empty">加载中…</p>
          <p v-else-if="!rows.length" class="dock__empty">暂无运单</p>
          <button
            v-for="row in rows"
            :key="row.id"
            type="button"
            class="row"
            :class="{ 'is-on': row.id === selectedId }"
            @click="pick(row)"
          >
            <span class="row__top">
              <b>{{ row.task_no }}</b>
              <StatusTag type="task" :value="row.status" />
            </span>
            <span class="row__vin" :title="row.vins || ''">VIN {{ row.vins || '—' }}</span>
            <span class="row__customer">{{ row.customer_name || '—' }}</span>
            <span class="row__route">
              <i class="dot"></i>
              <span>{{ shortPlace(row.ship_location) }}</span>
              <i class="arrow"></i>
              <span>{{ shortPlace(row.delivery_address) }}</span>
            </span>
            <span class="row__foot">
              <span>{{ row.carrier_name || '未分配承运商' }}</span>
              <span>{{ row.driver_name || '—' }}</span>
            </span>
          </button>
        </div>

        <div class="dock__pager">
          <n-pagination
            v-model:page="page"
            :page-size="size"
            :page-sizes="PAGE_SIZES"
            :item-count="total"
            :page-slot="3"
            show-size-picker
            size="small"
            @update:page-size="onSizeChange"
          />
        </div>
      </aside>
    </section>
  </div>
</template>

<style scoped>
.track {
  min-height: calc(100vh - 110px);
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  padding-bottom: 20px;
  overflow: auto;
}

.track > .stp-page__header,
.track > .query-card,
.track > .month-summary {
  flex: none;
}

.stage {
  position: relative;
  flex: 1;
  min-height: 460px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  overflow: hidden;
  background: #f5f6fb;
}

.stage__map {
  position: absolute;
  inset: 0;
  /* Leaflet 内部图层 z-index 到几百，压进地图自己的层，才不会盖住左侧列表和信息卡 */
  z-index: 1;
}

.stage :deep(.mp-legend) {
  left: 324px;
  bottom: 14px;
}

.dock {
  position: absolute;
  z-index: 4;
  left: 12px;
  top: 12px;
  bottom: 12px;
  width: 300px;
  display: flex;
  flex-direction: column;
  background: #ffffff;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.08);
}

.dock__head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 14px;
  border-bottom: 1px solid #eeeeee;
}

.dock__tabs {
  display: flex;
  gap: 18px;
}

.dock__tabs button {
  position: relative;
  padding: 14px 0 12px;
  border: none;
  background: none;
  color: #666666;
  font-size: 14px;
  cursor: pointer;
}

.dock__tabs button:hover {
  color: #1890ff;
}

.dock__tabs button.is-on {
  color: #1890ff;
  font-weight: 600;
}

.dock__tabs button.is-on::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  background: #1890ff;
}

.dock__tabs em {
  display: inline-block;
  min-width: 16px;
  margin-left: 4px;
  padding: 0 4px;
  border-radius: 8px;
  background: #f5f6fb;
  color: #1890ff;
  font-style: normal;
  font-size: 12px;
  line-height: 16px;
  text-align: center;
}

.dock__cancel {
  flex: none;
  padding: 0;
  border: none;
  background: none;
  color: #1890ff;
  font-size: 12px;
  cursor: pointer;
}

.dock__cancel:hover {
  color: #40a9ff;
}

.dock__tabs button:focus-visible,
.dock__cancel:focus-visible,
.row:focus-visible,
.info__icon:focus-visible {
  outline: 2px solid #1890ff;
  outline-offset: 2px;
}

.dock__punctual {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 6px 14px 7px;
  color: #999999;
  font-size: 12px;
  line-height: 18px;
}

.dock__punctual .is-ok {
  color: #18a058;
}

.dock__punctual .is-late {
  color: #f0a020;
}

.dock__punctual .is-over {
  color: #d03050;
}

.dock__list {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 8px;
}

.dock__empty {
  margin: 24px 8px;
  color: #999999;
  font-size: 14px;
  text-align: center;
}

.row {
  display: block;
  width: 100%;
  scroll-margin: 12px 0;
  margin-bottom: 8px;
  padding: 10px 12px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #ffffff;
  color: #2d3033;
  text-align: left;
  cursor: pointer;
}

.row.is-on {
  border-color: #10b981;
  background: #f3fbf8;
}

.row:not(.is-on):hover {
  border-color: #b5d8ff;
  background: #f7faff;
}

.row__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.row__top b {
  color: #2d3033;
  font-size: 14px;
  font-weight: 600;
}

.row__top :deep(.status-text) {
  padding: 0 6px;
  border-radius: 3px;
  background: color-mix(in srgb, currentColor 10%, transparent);
  font-size: 12px;
  line-height: 20px;
}

.row__time {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  color: #666666;
  font-size: 12px;
  line-height: 20px;
}

.row__time :deep(.status-text) {
  font-size: 14px;
  line-height: 22px;
  background: none;
  padding: 0;
}

.row__vin {
  display: block;
  margin: 6px 0 0;
  color: #666666;
  font-size: 12px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row__customer {
  display: block;
  margin: 6px 0 0;
  color: #666666;
  font-size: 12px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row__route {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  color: #2d3033;
  font-size: 13px;
  overflow: hidden;
}

.row__route span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row__route .dot {
  flex: none;
  width: 7px;
  height: 7px;
  border: 1px solid #10b981;
  border-radius: 50%;
  background: #d9f5ec;
}

.row__route .arrow {
  flex: none;
  position: relative;
  width: 18px;
  height: 1px;
  background: #b5b5b5;
}

.row__route .arrow::after {
  content: '';
  position: absolute;
  right: 0;
  top: -3px;
  border: 3px solid transparent;
  border-left: 5px solid #b5b5b5;
}

.row__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed #eeeeee;
  color: #999999;
  font-size: 12px;
}

.row__foot span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dock__pager {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8px 10px 10px;
  border-top: 1px solid #eeeeee;
  color: #666666;
  font-size: 12px;
}

.info {
  position: absolute;
  z-index: 5;
  left: 324px;
  top: 12px;
  width: 320px;
  max-height: calc(100% - 24px);
  overflow-y: auto;
  padding: 0 16px 12px;
  background: #ffffff;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.12);
}

.info__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 40px;
  margin: 0 -16px;
  padding: 0 12px 0 16px;
  border-bottom: 1px solid #f0f0f0;
}

.info__caption {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #2d3033;
  font-size: 13px;
}

.info__caption i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #1890ff;
}

.info__actions {
  display: flex;
  gap: 2px;
}

.info__icon {
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 3px;
  background: none;
  color: #999999;
  font-size: 15px;
  line-height: 24px;
  cursor: pointer;
}

.info__icon:hover {
  color: #1890ff;
  background: #f5f6fb;
}

.info__head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}

.info__head b {
  color: #1f2329;
  font-size: 16px;
  font-weight: 600;
}

.info__task-label {
  color: #8a8f99;
  font-size: 12px;
  font-weight: 400;
}

.info__head :deep(.status-text) {
  padding: 0 6px;
  border-radius: 3px;
  background: color-mix(in srgb, currentColor 10%, transparent);
  font-size: 12px;
  line-height: 20px;
}

.info__vins {
  margin: 6px 0 0;
  color: #8a8f99;
  font-size: 12px;
  line-height: 1.4;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  word-break: break-all;
}

.info__vins span {
  color: #646a73;
  font-weight: 600;
}

.info__stats {
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid #eef0f3;
  border-radius: 8px;
  background: #fbfcfd;
}

.info__progress {
  height: 6px;
  margin-bottom: 10px;
  border-radius: 999px;
  background: #e8ecf1;
  overflow: hidden;
}

.info__progress span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #60a5fa, #1890ff);
  transition: width 0.3s ease;
}

.info__kv {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.info__kv div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.info__kv span {
  color: #8a8f99;
  font-size: 12px;
  line-height: 16px;
}

.info__kv b {
  color: #2d3033;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.info__kv--sub {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed #e8ecf1;
}

.info__kv--sub b {
  font-size: 12px;
  font-weight: 600;
}

.info__planning {
  margin: 8px 0 0;
  color: #1890ff;
  font-size: 12px;
  line-height: 16px;
}

.info__grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 12px 0 0;
}

.info__grid div {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
}

.info__grid dt {
  flex: none;
  width: 72px;
  color: #8a8f99;
  font-size: 12px;
}

.info__grid dd {
  flex: 1;
  min-width: 0;
  margin: 0;
  color: #2d3033;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.info__grid dd :deep(.status-text) {
  font-size: 14px;
  line-height: 22px;
  background: none;
  padding: 0;
}

.info__route {
  margin-top: 12px;
  padding: 8px 10px;
  border-radius: 4px;
  background: #f7f8fa;
}

.info__route p {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  color: #2d3033;
  font-size: 13px;
  line-height: 1.5;
}

.info__route p + p {
  margin-top: 8px;
}

.tag {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-top: 1px;
  border-radius: 2px;
  font-style: normal;
  font-size: 10px;
  line-height: 1;
}

.tag--start {
  color: #10b981;
  background: rgba(16, 185, 129, 0.12);
}

.tag--end {
  color: #1890ff;
  background: rgba(24, 144, 255, 0.12);
}

.info__loc {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 12px;
}

.info__loc span {
  color: #8a8f99;
  font-size: 12px;
}

.info__loc b {
  color: #2d3033;
  font-size: 13px;
  font-weight: 400;
  word-break: break-all;
}

.info__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid #f0f0f0;
  color: #8a8f99;
  font-size: 12px;
}

.info__foot b {
  color: #2d3033;
  font-weight: 500;
}

@media (max-width: 900px) {
  .track {
    height: auto;
    min-height: calc(100vh - 110px);
    overflow: visible;
  }

  .stage {
    flex: none;
    height: 560px;
  }

  .dock {
    bottom: auto;
    height: 250px;
  }

  .info {
    top: auto;
    right: 12px;
    bottom: 12px;
    left: 12px;
    width: auto;
    max-height: calc(100% - 286px);
    overflow-y: auto;
  }
}
</style>
