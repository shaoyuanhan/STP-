<script setup lang="ts">
/**
 * 运输监控
 * 版式与 1.0 Demo 一致：左侧运单 dock（在途/历史页签）+ 地图 + 浮层运单卡片。
 * 点击左侧运单即加载该单轨迹并在图上展示，历史运单同样支持轨迹回看。
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import type { SelectOption } from 'naive-ui'
import { useRoute, useRouter } from 'vue-router'
import { listCarriers } from '@/services/carriers'
import { getTrackingTask, listTrackingTasks } from '@/services/tracking'
import type { TrackingTask, TrackingTaskDetail, TransportTrack } from '@/types/api'
import { matchCityGeo } from '@/lib/china-map'
import { datetime, formatPhone } from '@/utils/format'
import ChinaMap from '@/components/ChinaMap.vue'
import StatusTag from '@/components/StatusTag.vue'

type Scope = 'transit' | 'history'

const PAGE_SIZE = 20

const route = useRoute()
const router = useRouter()

const scope = ref<Scope>(route.query.scope === 'history' ? 'history' : 'transit')
const page = ref(1)
const total = ref(0)
const loading = ref(false)
const error = ref('')
const rows = ref<TrackingTask[]>([])
const selectedId = ref<number | null>(null)
const cardOpen = ref(true)
const detail = ref<TrackingTaskDetail | null>(null)

const draft = reactive({
  task_no: '',
  apply_no: '',
  customer_name: '',
  vin: '',
  carrier_id: null as number | null,
})
const applied = reactive({
  task_no: '',
  apply_no: '',
  customer_name: '',
  vin: '',
  carrier_id: null as number | null,
})
const carrierOptions = ref<SelectOption[]>([])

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
const stops = computed(() =>
  (detail.value?.tracks ?? [])
    .map((track: TransportTrack) => ({
      lng: Number(track.longitude),
      lat: Number(track.latitude),
      tip: track.location_desc || track.report_time || '',
    }))
    .filter((point) => Number.isFinite(point.lng) && Number.isFinite(point.lat)),
)
const arrived = computed(() => {
  const status = selected.value?.status
  return isHistory.value || status === 'ARRIVED' || status === 'FINISHED'
})
const hasRoute = computed(() => Boolean(origin.value || dest.value || stops.value.length))
const fitAvoid = computed(() => (cardOpen.value && selected.value ? [72, 88, 620, 140] : [48, 72, 300, 80]))
const legend = computed(() =>
  arrived.value
    ? [{ color: '#1890ff', text: '已行驶轨迹', kind: 'line' as const }]
    : [
        { color: '#1890ff', text: '已行驶轨迹', kind: 'line' as const },
        { color: '#999999', text: '待行驶路段', kind: 'line' as const, dashed: true },
      ],
)
const latest = computed(() => detail.value?.tracks?.slice(-1)[0] ?? selected.value?.latest_track ?? null)
/** 当前时速：取最近一条回传 */
const speedText = computed(() => {
  const speed = latest.value?.speed
  return speed === null || speed === undefined || speed === '' ? '—' : String(speed)
})
/** 当前位置：取最近一条回传的描述 */
const currentLocation = computed(() => latest.value?.location_desc || '—')
/** 最新上报时间 */
const latestReport = computed(() =>
  latest.value?.report_time ? datetime(latest.value.report_time) : '—',
)
/** 司机 / 电话：无司机时与正式环境一致展示「暂无司机信息」 */
const driverText = computed(() => {
  const row = selected.value
  if (!row?.driver_name) return '暂无司机信息'
  return row.driver_phone ? `${row.driver_name} · ${formatPhone(row.driver_phone)}` : row.driver_name
})

let listToken = 0
let detailToken = 0

async function loadList() {
  const token = ++listToken
  loading.value = true
  error.value = ''
  try {
    const result = await listTrackingTasks({
      scope: scope.value,
      page: page.value,
      size: PAGE_SIZE,
      task_no: applied.task_no || undefined,
      apply_no: applied.apply_no || undefined,
      customer_name: applied.customer_name || undefined,
      vin: applied.vin || undefined,
      carrier_id: applied.carrier_id ?? undefined,
    })
    if (token !== listToken) return
    rows.value = result?.list ?? []
    total.value = Number(result?.total ?? 0)
    const still = rows.value.some((row) => row.id === selectedId.value)
    if (!still) {
      selectedId.value = rows.value[0]?.id ?? null
      cardOpen.value = selectedId.value != null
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
  try {
    const result = await getTrackingTask(id)
    if (token !== detailToken) return
    detail.value = result
  } catch {
    if (token !== detailToken) return
    detail.value = null
  }
}

function search() {
  applied.task_no = draft.task_no.trim()
  applied.apply_no = draft.apply_no.trim()
  applied.customer_name = draft.customer_name.trim()
  applied.vin = draft.vin.trim()
  applied.carrier_id = draft.carrier_id
  if (page.value !== 1) page.value = 1
  else void loadList()
}

function reset() {
  draft.task_no = ''
  draft.apply_no = ''
  draft.customer_name = ''
  draft.vin = ''
  draft.carrier_id = null
  search()
}

function switchScope(next: Scope) {
  if (scope.value === next) return
  scope.value = next
  selectedId.value = null
  detail.value = null
  void router.replace({ query: next === 'history' ? { scope: 'history' } : {} })
  if (page.value !== 1) page.value = 1
  else void loadList()
}

function pick(row: TrackingTask) {
  selectedId.value = row.id
  cardOpen.value = true
  void loadDetail(row.id)
}

/** 取消选择：清空地图轨迹与详情卡片 */
function clearSelection() {
  selectedId.value = null
  detail.value = null
  cardOpen.value = false
}

function refreshDetail() {
  if (selectedId.value != null) void loadDetail(selectedId.value)
}

watch(
  () => route.query.scope,
  (value) => {
    const next: Scope = value === 'history' ? 'history' : 'transit'
    if (next === scope.value) return
    scope.value = next
    selectedId.value = null
    if (page.value !== 1) page.value = 1
    else void loadList()
  },
)

watch(page, () => {
  void loadList()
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
      <n-button :loading="loading" @click="loadList">刷新列表</n-button>
    </header>

    <n-card class="query-card" :bordered="false">
      <div class="query-bar">
        <div class="query-fields">
          <div class="query-item">
            <span>任务单号</span>
            <n-input
              v-model:value="draft.task_no"
              clearable
              placeholder="请输入任务单号"
              @keydown.enter="search"
            />
          </div>
          <div class="query-item">
            <span>发运申请单号</span>
            <n-input
              v-model:value="draft.apply_no"
              clearable
              placeholder="请输入发运申请单号"
              @keydown.enter="search"
            />
          </div>
          <div class="query-item">
            <span>客户名称</span>
            <n-input
              v-model:value="draft.customer_name"
              clearable
              placeholder="请输入客户名称"
              @keydown.enter="search"
            />
          </div>
          <div class="query-item">
            <span>VIN</span>
            <n-input
              v-model:value="draft.vin"
              clearable
              placeholder="请输入VIN"
              @keydown.enter="search"
            />
          </div>
          <div class="query-item">
            <span>承运商</span>
            <n-select
              v-model:value="draft.carrier_id"
              clearable
              filterable
              :options="carrierOptions"
              placeholder="请选择承运商"
            />
          </div>
        </div>
        <div class="query-buttons">
          <n-button type="primary" quaternary @click="reset">重置</n-button>
          <n-button type="primary" @click="search">查询</n-button>
        </div>
      </div>
    </n-card>

    <section class="stage">
      <ChinaMap
        class="stage__map"
        :mode="scope"
        :fit="hasRoute"
        :fit-avoid="fitAvoid"
        :origin="origin"
        :dest="dest"
        :stops="stops"
        :arrived="arrived"
        :legend="legend"
        height="100%"
      />

      <aside class="dock">
        <div class="dock__head">
          <div class="dock__tabs">
            <button type="button" :class="{ 'is-on': !isHistory }" @click="switchScope('transit')">
              在途运单
              <em v-if="!isHistory">{{ total }}</em>
            </button>
            <button type="button" :class="{ 'is-on': isHistory }" @click="switchScope('history')">
              历史运单
              <em v-if="isHistory">{{ total }}</em>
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
          <p v-else-if="!loading && !rows.length" class="dock__empty">暂无运单</p>
          <button
            v-for="row in rows"
            :key="row.id"
            type="button"
            class="row"
            :class="{ 'is-on': row.id === selectedId }"
            @click="pick(row)"
          >
            <div class="row__top">
              <b>{{ row.task_no }}</b>
              <StatusTag type="task" :value="row.status" />
            </div>
            <p class="row__customer">{{ row.customer_name || '—' }}</p>
            <div class="row__route">
              <i class="dot"></i>
              <span>{{ shortPlace(row.ship_location) }}</span>
              <i class="arrow"></i>
              <span>{{ shortPlace(row.delivery_address) }}</span>
            </div>
            <div class="row__foot">
              <span>{{ row.carrier_name || '未分配承运商' }}</span>
              <span>{{ row.driver_name || '—' }}</span>
            </div>
          </button>
        </div>

        <div class="dock__pager">
          <n-pagination
            v-model:page="page"
            :page-size="PAGE_SIZE"
            :item-count="total"
            :page-slot="5"
            size="small"
          />
          <span>20 条/页</span>
        </div>
      </aside>

      <section v-if="cardOpen && selected" class="info">
        <header class="info__bar">
          <span class="info__caption"><i></i>运输动态</span>
          <span class="info__actions">
            <button type="button" class="info__icon" title="刷新" @click="refreshDetail">⟳</button>
            <button type="button" class="info__icon" @click="cardOpen = false">×</button>
          </span>
        </header>

        <div class="info__head">
          <b>{{ selected.task_no }}</b>
          <StatusTag type="task" :value="selected.status" />
        </div>
        <p class="info__customer">{{ selected.customer_name || '—' }}</p>

        <dl class="info__grid">
          <div>
            <dt>司机 / 电话</dt>
            <dd>{{ driverText }}</dd>
          </div>
          <div>
            <dt>车型</dt>
            <dd>{{ selected.vehicle_models || '—' }}</dd>
          </div>
          <div>
            <dt>VIN</dt>
            <dd>{{ selected.vins || '—' }}</dd>
          </div>
        </dl>

        <div class="info__route">
          <p><i class="tag tag--start">起</i>{{ selected.ship_location || '—' }}</p>
          <p><i class="tag tag--end">终</i>{{ selected.delivery_address || '—' }}</p>
        </div>

        <div class="info__loc">
          <span>当前位置</span>
          <b>{{ currentLocation }}</b>
        </div>

        <div class="info__foot">
          <span>当前时速 <b>{{ speedText }}</b> km/h</span>
          <span>最新上报 <b>{{ latestReport }}</b></span>
        </div>
      </section>
    </section>
  </div>
</template>

<style scoped>
.track {
  height: calc(100vh - 110px);
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  padding-bottom: 20px;
  overflow: hidden;
}

.track > .stp-page__header,
.track > .query-card {
  flex: none;
}

.stage {
  position: relative;
  flex: 1;
  min-height: 0;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  overflow: hidden;
  background: #f5f6fb;
}

.stage__map {
  position: absolute;
  inset: 0;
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

.row__customer {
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
  justify-content: space-between;
  gap: 8px;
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

.info__head :deep(.status-text) {
  padding: 0 6px;
  border-radius: 3px;
  background: color-mix(in srgb, currentColor 10%, transparent);
  font-size: 12px;
  line-height: 20px;
}

.info__customer {
  margin: 6px 0 0;
  color: #8a8f99;
  font-size: 12px;
  line-height: 1.4;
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
