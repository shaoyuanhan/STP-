<script setup lang="ts">
/**
 * 承运商月报：各承运商当月到达任务的准点考核。
 * 按到达月归属：仅统计当月到达（已到达/已完结）的任务，在途不计入。
 * 时效为订单全链路履约口径，自任务创建时间起算，含派单与出库等待。
 */
import { h, onMounted, ref, watch } from 'vue'
import type { DataTableColumns } from 'naive-ui'
import { useMessage } from 'naive-ui'
import { useRoute, useRouter } from 'vue-router'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import { currentMonth } from '@/views/reports/shared'
import { exportCarrierAssessment, getCarrierAssessment, type CarrierAssessmentRow } from '@/services/reports'
import { can } from '@/services/portal'

const message = useMessage()
const route = useRoute()
const router = useRouter()

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/

const initialMonth = typeof route.query.month === 'string' && MONTH_RE.test(route.query.month) ? route.query.month : currentMonth()
const month = ref<string | null>(initialMonth)
const appliedMonth = ref<string | null>(initialMonth)
const loading = ref(false)
const exporting = ref(false)
const rows = ref<CarrierAssessmentRow[]>([])

const count = { align: 'right' as const }

const columns: DataTableColumns<CarrierAssessmentRow> = [
  { title: '承运商', key: 'carrier_name', minWidth: 180, align: 'left' },
  { title: '到达', key: 'task_count', minWidth: 64, ...count },
  { title: '准点', key: 'on_time_count', minWidth: 64, ...count },
  { title: '晚点', key: 'within_grace_count', minWidth: 64, ...count },
  {
    title: '超时',
    key: 'over_grace_count',
    minWidth: 64,
    align: 'right',
    render: (row) => h('span', { style: { color: '#d03050' } }, String(row.over_grace_count)),
  },
  {
    title: '准点率',
    key: 'on_time_rate',
    minWidth: 80,
    align: 'right',
    render: (row) => row.on_time_rate || '-',
  },
]

async function load() {
  loading.value = true
  const target = appliedMonth.value || currentMonth()
  appliedMonth.value = target
  month.value = target
  try {
    const data = await getCarrierAssessment(target)
    rows.value = data.list ?? []
  } catch (error) {
    rows.value = []
    message.error(error instanceof Error ? error.message : '报表加载失败')
  } finally {
    loading.value = false
  }
}

function handleSearch() {
  appliedMonth.value = month.value || currentMonth()
  void load()
}

function handleReset() {
  month.value = currentMonth()
  handleSearch()
}

watch(appliedMonth, (value) => {
  void router.replace({ query: value ? { month: value } : {} })
})

watch(
  () => route.query.month,
  (value) => {
    const next = typeof value === 'string' && MONTH_RE.test(value) ? value : currentMonth()
    if (next === month.value) return
    month.value = next
    appliedMonth.value = next
    void load()
  },
)

async function handleExport() {
  if (exporting.value) return
  exporting.value = true
  try {
    const filename = await exportCarrierAssessment(appliedMonth.value || currentMonth())
    message.success(`已导出：${filename}`)
  } catch (error) {
    message.error(error instanceof Error ? error.message : '导出失败，请稍后重试')
  } finally {
    exporting.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="stp-page carrier-report">
    <header class="stp-page__header">
      <h1 class="stp-page__title">整车运输 · 承运商月报</h1>
    </header>

    <n-card class="query-card" :bordered="false">
      <QueryBar>
        <QueryField label="月份">
          <n-date-picker v-model:formatted-value="month" type="month" value-format="yyyy-MM" placeholder="选择月份" />
        </QueryField>
        <template #actions>
          <n-button @click="handleReset">重置</n-button>
          <n-button type="primary" @click="handleSearch">查询</n-button>
        </template>
      </QueryBar>
    </n-card>

    <n-card class="table-card report-card" :bordered="false">
      <div class="table-toolbar">
        <div class="table-summary">
          <span>共 {{ rows.length }} 家承运商</span>
          <span class="table-toolbar__hint">按到达月归属：仅统计当月到达（已到达/已完结）的任务，在途晚点、超时不计入考核。准点率 = 准点 / 到达。时效为订单全链路履约口径，自任务创建时间起算（含派单与出库等待）：晚不足 1 分钟算准点，晚 1 分钟至 24 小时算晚点，超过 24 小时算超时。</span>
        </div>
        <div class="table-toolbar__actions">
          <n-button v-if="can('reports:export')" :loading="exporting" @click="handleExport">导出</n-button>
        </div>
      </div>
      <n-data-table
        class="report-table"
        :columns="columns"
        :data="rows"
        :loading="loading"
        :pagination="false"
        size="small"
        table-layout="fixed"
        :row-key="(row: CarrierAssessmentRow) => String(row.carrier_id ?? 'none')"
      />
    </n-card>
  </div>
</template>

<style scoped>
.carrier-report {
  --qb-label-width: 42px;
  --qb-control-width: 160px;
}

.report-card {
  width: 100%;
}

.report-table {
  width: 100%;
}

.report-table :deep(table) {
  width: 100% !important;
  table-layout: fixed;
}

.report-table :deep(.n-data-table-th) {
  background: #fafafc;
  color: #666666;
  font-size: 13px;
  font-weight: 500;
  white-space: normal;
  line-height: 18px;
}

.report-table :deep(.n-data-table-td) {
  color: #2d3033;
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}
</style>
