<script setup lang="ts">
import { computed } from 'vue'

export interface PieSlice {
  label: string
  value: number
  color: string
}

const props = withDefaults(
  defineProps<{
    data: PieSlice[]
    /** 内径占比，> 0 时为环形图 */
    donut?: number
    size?: number
    /** 环心说明，一车一单时用合计 */
    center?: string
    /** 已有明细表时可关掉图例，避免重复 */
    showLegend?: boolean
    /** pair：环图与纵向图例靠在一起并居中，不把图例撑到卡片另一侧 */
    layout?: 'fill' | 'pair'
  }>(),
  { donut: 0.58, size: 148, center: '合计', showLegend: true, layout: 'fill' },
)

const total = computed(() => props.data.reduce((sum, item) => sum + item.value, 0))

const slices = computed(() => {
  const sum = total.value
  if (!sum) return []
  const radius = 50
  const inner = radius * props.donut
  let angle = -Math.PI / 2

  return props.data
    .filter((item) => item.value > 0)
    .map((item) => {
      const ratio = item.value / sum
      const start = angle
      const end = angle + ratio * Math.PI * 2
      angle = end
      const large = ratio > 0.5 ? 1 : 0
      const point = (a: number, r: number) => `${(50 + r * Math.cos(a)).toFixed(3)},${(50 + r * Math.sin(a)).toFixed(3)}`
      const path =
        ratio >= 0.9999
          ? `M ${point(0, radius)} A ${radius} ${radius} 0 1 1 ${point(Math.PI * 1.9999, radius)} ` +
            `L ${point(Math.PI * 1.9999, inner)} A ${inner} ${inner} 0 1 0 ${point(0, inner)} Z`
          : `M ${point(start, radius)} A ${radius} ${radius} 0 ${large} 1 ${point(end, radius)} ` +
            `L ${point(end, inner)} A ${inner} ${inner} 0 ${large} 0 ${point(start, inner)} Z`
      return { ...item, path, ratio }
    })
})
</script>

<template>
  <div class="pie" :class="{ 'pie--no-legend': !showLegend, 'pie--pair': layout === 'pair' }">
    <div class="pie__chart" :style="{ width: `${size}px`, height: `${size}px` }">
      <svg v-if="slices.length" viewBox="0 0 100 100" role="img" aria-label="占比图">
        <path
          v-for="slice in slices"
          :key="slice.label"
          :d="slice.path"
          :fill="slice.color"
          stroke="#fff"
          stroke-width="0.6"
        >
          <title>{{ slice.label }} {{ slice.value }}（{{ (slice.ratio * 100).toFixed(1) }}%）</title>
        </path>
      </svg>
      <div v-else class="pie__empty">暂无数据</div>
      <div v-if="slices.length" class="pie__center">
        <strong>{{ total }}</strong>
        <span>{{ center }}</span>
      </div>
    </div>

    <ul v-if="showLegend" class="pie__legend">
      <li v-for="item in data" :key="item.label" :class="{ 'is-zero': !item.value }">
        <i :style="{ background: item.color }" />
        <span class="pie__name">{{ item.label }}</span>
        <span class="pie__value">{{ item.value }}</span>
        <span class="pie__ratio">{{ total ? ((item.value / total) * 100).toFixed(0) : 0 }}%</span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.pie {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 10px 18px;
  width: 100%;
}

.pie--no-legend {
  grid-template-columns: auto;
  justify-content: center;
}

.pie--pair {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 20px;
  width: max-content;
  max-width: 100%;
}

.pie--pair .pie__legend {
  display: flex;
  flex-direction: column;
  flex: none;
  width: 168px;
  gap: 8px;
  grid-template-columns: none;
}

.pie--pair .pie__legend li {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr) auto 36px;
  column-gap: 6px;
  align-items: center;
}

.pie--pair .pie__name {
  flex: none;
}

.pie__chart {
  position: relative;
  flex-shrink: 0;
}

.pie__chart svg {
  width: 100%;
  height: 100%;
}

.pie__center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  pointer-events: none;
}

.pie__center strong {
  font-size: 22px;
  font-weight: 600;
  line-height: 1.2;
  color: #1f2329;
  font-variant-numeric: tabular-nums;
}

.pie__center span {
  font-size: 12px;
  color: #8a8f99;
}

.pie__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  border: 10px solid #f2f3f5;
  border-radius: 50%;
  color: #a0a5ad;
  font-size: 13px;
}

.pie__legend {
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(132px, 1fr));
  gap: 4px 14px;
  align-content: center;
}

.pie__legend li {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 18px;
}

.pie__legend li.is-zero {
  opacity: 0.45;
}

.pie__legend i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  flex-shrink: 0;
}

.pie__name {
  color: #4b5261;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pie__value {
  color: #1f2329;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.pie__ratio {
  width: 38px;
  text-align: right;
  color: #8a8f99;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

@media (max-width: 560px) {
  .pie {
    grid-template-columns: minmax(0, 1fr);
    justify-items: center;
    gap: 16px;
  }

  .pie__legend {
    width: 100%;
  }

  .pie__chart {
    margin: 0 auto;
  }
}
</style>
