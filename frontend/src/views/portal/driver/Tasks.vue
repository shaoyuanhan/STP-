<script setup lang="ts">
/**
 * 司机端 - 我的任务（H5）
 * 按待提车 / 运输中 / 待结单 / 已完成分组
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { useMessage } from 'naive-ui'
import StatusBadge from '@/components/portal/StatusBadge.vue'
import { fetchDriverTasks } from '@/services/portal'
import type { PortalTask } from '@/services/portal'

const message = useMessage()

const TABS = [
  { key: 'pending_pickup', label: '待提车' },
  { key: 'transit', label: '运输中' },
  { key: 'pending_finish', label: '待结单' },
  { key: 'finished', label: '已完成' },
]

const tab = ref('pending_pickup')
const list = ref<PortalTask[]>([])
const total = ref(0)
const page = ref(1)
const loading = ref(false)
const finished = computed(() => list.value.length >= total.value)

const filterExpanded = ref(false)
const filters = reactive({
  task_no: '',
  order_no: '',
  vin: '',
  customer_name: '',
})
const applied = ref({ task_no: '', order_no: '', vin: '', customer_name: '' })

function search() {
  applied.value = {
    task_no: filters.task_no.trim(),
    order_no: filters.order_no.trim(),
    vin: filters.vin.trim(),
    customer_name: filters.customer_name.trim(),
  }
  load(true)
}

function resetFilters() {
  filters.task_no = ''
  filters.order_no = ''
  filters.vin = ''
  filters.customer_name = ''
  search()
}

async function load(reset = false) {
  if (loading.value) return
  if (reset) {
    page.value = 1
    list.value = []
    total.value = 0
  }
  loading.value = true
  try {
    const res = await fetchDriverTasks({
      page: page.value,
      size: 10,
      tab: tab.value,
      task_no: applied.value.task_no || undefined,
      order_no: applied.value.order_no || undefined,
      vin: applied.value.vin || undefined,
      customer_name: applied.value.customer_name || undefined,
    })
    list.value = reset ? res.list : [...list.value, ...res.list]
    total.value = res.total
  } catch (e) {
    message.error(e instanceof Error ? e.message : '任务加载失败')
  } finally {
    loading.value = false
  }
}

function switchTab(key: string) {
  if (tab.value === key) return
  tab.value = key
  load(true)
}

function loadMore() {
  if (finished.value || loading.value) return
  page.value += 1
  load()
}

function money(value: number | string | null | undefined) {
  return value == null ? '-' : `¥${Number(value).toFixed(2)}`
}

function displayFreight(task: PortalTask) {
  if (task.actual_freight == null) return money(task.plan_freight)
  return money(Number(task.actual_freight) + Number(task.exception_fee || 0))
}

function customerInitial(name?: string | null) {
  return (name || '客').trim().slice(0, 1)
}

onMounted(() => load(true))
</script>

<template>
  <div class="dtasks">
    <div class="dtasks__tabs">
      <button
        v-for="item in TABS"
        :key="item.key"
        type="button"
        class="dtasks__tab"
        :class="{ 'dtasks__tab--active': tab === item.key }"
        @click="switchTab(item.key)"
      >
        {{ item.label }}
      </button>
    </div>

    <div class="dtasks__filter">
      <div class="dtasks__filter-top">
        <n-input
          v-model:value="filters.task_no"
          size="small"
          placeholder="任务号"
          clearable
          @keydown.enter="search"
          @clear="search"
        />
        <n-button size="small" type="primary" class="dtasks__search" @click="search">查询</n-button>
        <button
          type="button"
          class="dtasks__more"
          :class="{ 'dtasks__more--open': filterExpanded }"
          @click="filterExpanded = !filterExpanded"
        >
          筛选
          <span class="dtasks__more-arrow" />
        </button>
      </div>
      <div v-if="filterExpanded" class="dtasks__filter-more">
        <n-input
          v-model:value="filters.order_no"
          size="small"
          placeholder="订单号"
          clearable
          @keydown.enter="search"
          @clear="search"
        />
        <n-input
          v-model:value="filters.vin"
          size="small"
          placeholder="车架号 VIN"
          clearable
          @keydown.enter="search"
          @clear="search"
        />
        <n-input
          v-model:value="filters.customer_name"
          size="small"
          placeholder="客户名称"
          clearable
          @keydown.enter="search"
          @clear="search"
        />
        <div class="dtasks__filter-actions">
          <n-button size="tiny" quaternary @click="resetFilters">重置全部</n-button>
        </div>
      </div>
    </div>

    <n-spin :show="loading && !list.length">
      <div v-if="!list.length && !loading" class="dtasks__empty">
        <span class="dtasks__empty-icon" aria-hidden="true">
          <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 14h18v18H6z" />
            <path d="M24 20h9l7 7v5H24z" />
            <circle cx="14" cy="34" r="3.2" />
            <circle cx="33" cy="34" r="3.2" />
            <path d="M6 27h18" />
          </svg>
        </span>
        <p class="dtasks__empty-title">暂无任务</p>
        <p class="dtasks__empty-desc">有新任务时承运商会短信通知您</p>
      </div>

      <router-link
        v-for="task in list"
        :key="task.id"
        :to="`/m/tasks/${task.id}`"
        class="tcard"
      >
        <div class="tcard__head">
          <span class="tcard__no">{{ task.task_no }}</span>
          <span class="tcard__status">
            <StatusBadge :status="task.status" size="small" />
          </span>
        </div>

        <div class="tcard__route">
          <div class="tcard__leg">
            <span class="tcard__pin tcard__pin--from">提</span>
            <span class="tcard__text">{{ task.pickup_address || task.ship_location || task.pickup_area || '-' }}</span>
          </div>
          <span class="tcard__connector" aria-hidden="true" />
          <div class="tcard__leg">
            <span class="tcard__pin tcard__pin--to">送</span>
            <span class="tcard__text">{{ task.delivery_address || task.delivery_area || '-' }}</span>
          </div>
        </div>

        <div v-if="task.vins" class="tcard__vin">
          <span class="tcard__vin-label">VIN</span>
          <span class="tcard__vin-value">{{ task.vins }}</span>
        </div>
        <div v-if="task.order_no" class="tcard__order">
          <em>订单</em>{{ task.order_no }}
        </div>

        <div class="tcard__foot">
          <span class="tcard__customer">
            <i class="tcard__avatar">{{ customerInitial(task.customer_name) }}</i>
            <span>{{ task.customer_name }}</span>
          </span>
          <span class="tcard__freight">
            <em>{{ task.actual_freight == null ? '计划运费' : '实际运费' }}</em>
            <b>{{ displayFreight(task) }}</b>
          </span>
        </div>
      </router-link>

      <div v-if="list.length && !finished" class="dtasks__more-btn">
        <n-button size="small" :loading="loading" @click="loadMore">加载更多</n-button>
      </div>
      <div v-if="list.length && finished" class="dtasks__end">已显示全部</div>
    </n-spin>
  </div>
</template>

<style scoped>
.dtasks {
  padding-bottom: 8px;
}
.dtasks__tabs {
  position: sticky;
  top: -12px;
  z-index: 3;
  display: flex;
  gap: 4px;
  margin-bottom: 12px;
  padding: 4px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #ffffff;
}
.dtasks__tab {
  flex: 1;
  min-height: 34px;
  padding: 7px 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: #666666;
  font-size: 12px;
  cursor: pointer;
  transition: color 0.18s ease, background-color 0.18s ease;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
}
.dtasks__tab:hover {
  color: #1890ff;
  background: #f5f6fb;
}
.dtasks__tab--active,
.dtasks__tab--active:hover {
  background: #1890ff;
  color: #ffffff;
  font-weight: 500;
}
.dtasks__tab:focus-visible,
.dtasks__more:focus-visible,
.tcard:focus-visible {
  outline: 2px solid #1890ff;
  outline-offset: 2px;
}
.dtasks__filter {
  margin-bottom: 12px;
  padding: 12px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #ffffff;
}
.dtasks__filter-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dtasks__filter-top :deep(.n-input),
.dtasks__filter-more :deep(.n-input) {
  --n-border-radius: 4px;
}
.dtasks__search {
  flex: none;
}
.dtasks__more {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  padding: 0 2px;
  border: none;
  background: none;
  color: #666666;
  font-size: 12px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
}
.dtasks__more:hover {
  color: #1890ff;
}
.dtasks__more-arrow {
  width: 6px;
  height: 6px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(45deg) translateY(-1px);
  transition: transform 0.2s ease;
}
.dtasks__more--open .dtasks__more-arrow {
  transform: rotate(225deg) translateY(-1px);
}
.dtasks__filter-more {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed #eeeeee;
}
.dtasks__filter-actions {
  display: flex;
  justify-content: flex-end;
}
.dtasks__empty {
  padding: 48px 16px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #ffffff;
  text-align: center;
}
.dtasks__empty-icon {
  display: inline-flex;
  width: 64px;
  height: 64px;
  margin-bottom: 14px;
  border-radius: 4px;
  align-items: center;
  justify-content: center;
  color: #1890ff;
  background: #f5f6fb;
}
.dtasks__empty-icon svg {
  width: 36px;
  height: 36px;
}
.dtasks__empty-title {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  color: #2d3033;
}
.dtasks__empty-desc {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.7;
  color: #999999;
}
.tcard {
  display: block;
  margin-bottom: 12px;
  padding: 14px 16px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #ffffff;
  color: inherit;
  text-decoration: none;
  overflow: hidden;
  transition: border-color 0.18s ease, background-color 0.18s ease;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
}
.tcard:hover {
  border-color: #1890ff;
}
.tcard:active {
  background: #f7fafd;
}
.tcard__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.tcard__no {
  color: #2d3033;
  font-family: 'DIN Alternate', 'Roboto Mono', Menlo, monospace;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.3px;
  overflow-wrap: anywhere;
}
.tcard__status {
  flex: none;
  font-size: 12px;
}
.tcard__status :deep(.status-text) {
  font-size: 12px;
  line-height: 18px;
}
.tcard__route {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #fafafa;
}
.tcard__leg {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.tcard__pin {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  margin-top: 1px;
  border-radius: 4px;
  color: #ffffff;
  font-size: 10px;
  font-weight: 500;
}
.tcard__pin--from {
  background: #1890ff;
}
.tcard__pin--to {
  background: #18a058;
}
.tcard__connector {
  display: block;
  width: 1px;
  height: 14px;
  margin: 4px 0 4px 10px;
  border-left: 1px dashed #d9d9d9;
}
.tcard__text {
  min-width: 0;
  color: #2d3033;
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.tcard__vin {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #f5f6fb;
}
.tcard__vin-label {
  flex: none;
  padding: 2px 6px;
  border-radius: 4px;
  background: #1890ff;
  color: #ffffff;
  font-size: 11px;
  font-weight: 500;
}
.tcard__vin-value {
  min-width: 0;
  color: #2d3033;
  font-family: 'DIN Alternate', 'Roboto Mono', Menlo, monospace;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0.5px;
  overflow-wrap: anywhere;
}
.tcard__order {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  margin-top: 10px;
  padding: 4px 8px;
  border-radius: 4px;
  background: #fafafa;
  color: #666666;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.tcard__order em {
  color: #999999;
  font-size: 11px;
  font-style: normal;
}
.tcard__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid #eeeeee;
}
.tcard__customer {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: #666666;
  font-size: 12px;
}
.tcard__customer > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tcard__avatar {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: #e6f7ff;
  color: #1890ff;
  font-size: 12px;
  font-style: normal;
  font-weight: 500;
}
.tcard__freight {
  flex: none;
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}
.tcard__freight em {
  color: #999999;
  font-size: 11px;
  font-style: normal;
}
.tcard__freight b {
  color: #f0a020;
  font-family: 'DIN Alternate', 'Roboto Mono', Menlo, monospace;
  font-size: 16px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.dtasks__more-btn {
  display: flex;
  justify-content: center;
  padding: 6px 0 4px;
}
.dtasks__end {
  padding: 14px 0 4px;
  color: #999999;
  font-size: 11px;
  text-align: center;
}
@media (prefers-reduced-motion: reduce) {
  .dtasks__tab,
  .dtasks__more-arrow,
  .tcard {
    transition: none;
  }
}
</style>
