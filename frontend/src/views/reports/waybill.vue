<script setup lang="ts">
/**
 * 运单月报：一张表、一个月份。
 * 发运只看出库月；准点、晚点、超时、准点率只看到达月。
 */
import { h, onMounted, ref } from 'vue'
import type { DataTableColumns } from 'naive-ui'
import { useMessage } from 'naive-ui'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import { getWaybillMonthReport, type WaybillMonthReport } from '@/services/reports'

const message = useMessage()

const month = ref<string | null>(null)
const appliedMonth = ref<string | null>(null)
const loading = ref(false)
const rows = ref<WaybillMonthReport[]>([])

const count = { align: 'right' as const }

const columns: DataTableColumns<WaybillMonthReport> = [
  { title: '月份', key: 'month', width: 88, align: 'left' },
  { title: '发运', key: 'shipped', minWidth: 56, ...count },
  { title: '待派单', key: 'wait_dispatch', minWidth: 64, ...count },
  { title: '已派单', key: 'dispatched', minWidth: 64, ...count },
  { title: '承运商已接单', key: 'carrier_accepted', minWidth: 96, ...count },
  { title: '已提车', key: 'picked', minWidth: 64, ...count },
  { title: '已出库', key: 'outbound', minWidth: 64, ...count },
  { title: '在途', key: 'in_transit', minWidth: 52, ...count },
  { title: '已到达', key: 'arrived', minWidth: 64, ...count },
  { title: '已完结', key: 'finished', minWidth: 64, ...count },
  { title: '已取消', key: 'cancelled', minWidth: 64, ...count },
  { title: '准点', key: 'punctual', minWidth: 52, ...count },
  { title: '晚点', key: 'within_grace', minWidth: 52, ...count },
  {
    title: '超时',
    key: 'over_grace',
    minWidth: 52,
    align: 'right',
    render: (item) => h('span', { style: { color: '#d03050' } }, String(item.over_grace)),
  },
  {
    title: '准点率',
    key: 'on_time_rate',
    minWidth: 72,
    align: 'right',
    render: (item) => item.on_time_rate || '-',
  },
]

async function load() {
  loading.value = true
  try {
    const data = await getWaybillMonthReport(appliedMonth.value)
    rows.value = data.list ?? []
  } catch (error) {
    rows.value = []
    message.error(error instanceof Error ? error.message : '报表加载失败')
  } finally {
    loading.value = false
  }
}

function handleSearch() {
  appliedMonth.value = month.value || null
  void load()
}

function handleReset() {
  month.value = null
  appliedMonth.value = null
  void load()
}

onMounted(load)
</script>

<template>
  <div class="stp-page waybill-report">
    <header class="stp-page__header">
      <h1 class="stp-page__title">整车运输 · 运单月报</h1>
    </header>

    <n-card class="query-card" :bordered="false">
      <QueryBar>
        <QueryField label="月份">
          <n-date-picker v-model:formatted-value="month" type="month" value-format="yyyy-MM" clearable placeholder="全部月份" />
        </QueryField>
        <template #actions>
          <n-button @click="handleReset">重置</n-button>
          <n-button type="primary" @click="handleSearch">查询</n-button>
        </template>
      </QueryBar>
    </n-card>

    <n-card class="table-card report-card" :bordered="false">
      <p class="rule">发运和各任务状态按出库月计，承运商考核按到达月计。准点率 = 准点 / 已到达。在途晚点、超时不计入承运商考核。跨月任务不拆进同一列。</p>
      <n-data-table
        class="report-table"
        :columns="columns"
        :data="rows"
        :loading="loading"
        :pagination="false"
        size="small"
        table-layout="fixed"
        :row-key="(item: WaybillMonthReport) => item.month"
      />
    </n-card>
  </div>
</template>

<style scoped>
.waybill-report {
  --qb-label-width: 42px;
  --qb-control-width: 160px;
}

.waybill-report :deep(.qb__actions) {
  margin-left: 0;
  gap: 8px;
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

.rule {
  margin: 12px 15px 10px;
  color: #999999;
  font-size: 12px;
  line-height: 18px;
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
