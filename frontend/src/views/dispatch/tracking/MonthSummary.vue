<script setup lang="ts">
/**
 * 运输监控顶部的月汇总。只请求报表月总览，不和在途列表、轨迹共用一次刷新。
 */
import { computed, onMounted, ref } from 'vue'
import { useMessage } from 'naive-ui'
import { getMonthOverview, type MonthSummary } from '@/services/reports'
import { ABNORMAL_COLOR, NORMAL_COLOR, TOTAL_COLOR, WARN_COLOR, currentMonth } from '@/views/reports/shared'

const message = useMessage()
const month = ref<string | null>(currentMonth())
const loading = ref(false)
const summary = ref<MonthSummary | null>(null)

const metrics = computed(() => {
  const row = summary.value
  return [
    { key: 'total', label: '总量', value: row?.total_tasks ?? 0, color: TOTAL_COLOR, note: '当月出库' },
    { key: 'punctual', label: '准点', value: row?.punctual_tasks ?? 0, color: NORMAL_COLOR, note: '含在途与已到达' },
    { key: 'late', label: '晚点', value: row?.within_grace_tasks ?? 0, color: WARN_COLOR, note: '含在途与已到达' },
    { key: 'over', label: '超时', value: row?.over_grace_tasks ?? 0, color: ABNORMAL_COLOR, note: '含在途与已到达' },
  ]
})

async function loadSummary() {
  const target = month.value || currentMonth()
  month.value = target
  loading.value = true
  try {
    const data = await getMonthOverview(target)
    summary.value = data.summary
  } catch (error) {
    message.error(error instanceof Error ? error.message : '月汇总加载失败')
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadSummary()
})
</script>

<template>
  <section class="month-summary" aria-label="当月汇总">
    <header class="month-summary__head">
      <div>
        <h2>当月汇总</h2>
        <p>按出库月份统计 · 与在途列表、轨迹分开刷新</p>
      </div>
      <div class="month-summary__tools">
        <n-date-picker v-model:formatted-value="month" type="month" value-format="yyyy-MM" clearable />
        <n-button :loading="loading" @click="loadSummary">查询</n-button>
      </div>
    </header>

    <n-spin :show="loading">
      <div class="month-kpis">
        <article
          v-for="item in metrics"
          :key="item.key"
          class="month-kpi"
          :class="{ 'is-zero': item.key !== 'total' && !item.value }"
        >
          <span>{{ item.label }}</span>
          <b :style="{ color: item.key !== 'total' && !item.value ? '#c5c8ce' : item.color }">{{ item.value }}</b>
          <em>{{ item.note }}</em>
        </article>
      </div>
    </n-spin>
  </section>
</template>

<style scoped>
.month-summary {
  margin-bottom: 8px;
  padding: 8px 12px 10px;
  background: #fff;
  border: 1px solid #eeeeee;
  border-radius: 4px;
}

.month-summary__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.month-summary__head h2 {
  margin: 0;
  color: #2d3033;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}

.month-summary__head p {
  margin: 2px 0 0;
  color: #999999;
  font-size: 12px;
  line-height: 16px;
}

.month-summary__tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.month-summary__tools :deep(.n-date-picker) {
  width: 140px;
}

.month-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.month-kpi {
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #fafafc;
}

.month-kpi span,
.month-kpi em {
  display: block;
  color: #666666;
  font-size: 12px;
  font-style: normal;
  line-height: 16px;
}

.month-kpi b {
  display: block;
  margin: 2px 0;
  font-size: 26px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.month-kpi.is-zero em,
.month-kpi.is-zero span {
  color: #c5c8ce;
}

@media (max-width: 900px) {
  .month-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
