<script setup lang="ts">
/**
 * 报表柱状图。高度按行数固定，不随页面宽度拉成一条或铺满一屏。
 * 柱子颜色来自设计规范，图例是带色文字。
 */
import { computed } from 'vue'

interface Series {
  name: string
  color: string
  values: number[]
}

const props = defineProps<{
  categories: string[]
  series: Series[]
  horizontal?: boolean
}>()

const slot = computed(() => (
  props.horizontal ? 0 : Math.max(88, Math.floor(520 / Math.max(props.categories.length, 1)))
))
const pad = { top: 28, right: 16, bottom: 32, left: 40 }
const rowH = 36

const width = computed(() => (
  props.horizontal
    ? 640
    : pad.left + pad.right + Math.max(props.categories.length, 1) * slot.value
))
const height = computed(() => (
  props.horizontal
    ? pad.top + Math.max(props.categories.length, 1) * rowH + 8
    : 280
))
const plotW = computed(() => width.value - pad.left - pad.right)
const plotH = computed(() => height.value - pad.top - pad.bottom)
const peak = computed(() => Math.max(1, ...props.series.flatMap((item) => item.values.map((value) => Number(value) || 0))))

const ticks = computed(() => {
  const steps = 4
  return Array.from({ length: steps + 1 }, (_, index) => ({
    value: Math.round((peak.value * (steps - index)) / steps),
    y: pad.top + (plotH.value * index) / steps,
  }))
})

const grouped = computed(() => {
  const groupW = slot.value
  const barW = props.categories.length <= 3 ? 36 : 16
  const bars = props.categories.flatMap((_, groupIndex) => {
    const groupX = pad.left + groupIndex * groupW
    const used = barW * props.series.length
    const offset = (groupW - used) / 2
    return props.series.map((series, seriesIndex) => {
      const value = Number(series.values[groupIndex]) || 0
      const h = value > 0 ? Math.max(2, (value / peak.value) * plotH.value) : 0
      return {
        x: groupX + offset + seriesIndex * barW,
        y: pad.top + plotH.value - h,
        w: barW - 4,
        h,
        color: series.color,
        value,
        labelX: groupX + offset + seriesIndex * barW + (barW - 4) / 2,
      }
    })
  })
  return { groupW, bars }
})

const rows = computed(() => props.categories.map((label, index) => {
  const perBar = props.series.length === props.categories.length && props.series.every((item) => item.values.length === 1)
  const value = perBar ? (Number(props.series[index]?.values[0]) || 0) : (Number(props.series[0]?.values[index]) || 0)
  const color = perBar ? (props.series[index]?.color || '#1890ff') : (props.series[0]?.color || '#1890ff')
  const y = pad.top + index * rowH
  const barH = 16
  const maxW = plotW.value - 148
  return {
    label,
    value,
    color,
    y,
    h: barH,
    w: value > 0 ? Math.max(2, (value / peak.value) * maxW) : 0,
  }
}))
</script>

<template>
  <div class="chart-scroll">
    <svg
      class="chart"
      :viewBox="`0 0 ${width} ${height}`"
      :style="{ width: horizontal ? '100%' : `${width}px`, height: `${height}px` }"
      role="img"
    >
      <template v-if="!horizontal">
        <line
          :x1="pad.left"
          :x2="width - pad.right"
          :y1="pad.top + plotH"
          :y2="pad.top + plotH"
          stroke="#eee"
        />
        <line
          v-for="tick in ticks"
          :key="tick.value"
          :x1="pad.left"
          :x2="width - pad.right"
          :y1="tick.y"
          :y2="tick.y"
          stroke="#eee"
        />
        <text
          v-for="tick in ticks"
          :key="`label-${tick.value}`"
          :x="pad.left - 8"
          :y="tick.y + 4"
          text-anchor="end"
          fill="#666"
          font-size="12"
        >{{ tick.value }}</text>
        <rect
          v-for="(bar, index) in grouped.bars"
          :key="index"
          :x="bar.x"
          :y="bar.y"
          :width="bar.w"
          :height="bar.h"
          :fill="bar.color"
        />
        <text
          v-for="(bar, index) in grouped.bars.filter((item) => item.value > 0)"
          :key="`v-${index}`"
          :x="bar.labelX"
          :y="Math.max(pad.top + 12, bar.y - 4)"
          text-anchor="middle"
          fill="#666"
          font-size="11"
        >{{ bar.value }}</text>
        <text
          v-for="(label, index) in categories"
          :key="label"
          :x="pad.left + grouped.groupW * index + grouped.groupW / 2"
          :y="height - 10"
          text-anchor="middle"
          fill="#666"
          font-size="12"
        >{{ label }}</text>
      </template>
      <template v-else>
        <g v-for="bar in rows" :key="bar.label">
          <text :x="8" :y="bar.y + 18" fill="#2d3033" font-size="14">{{ bar.label }}</text>
          <rect :x="118" :y="bar.y + 6" :width="Math.max(bar.w, 0)" :height="bar.h" :fill="bar.color" />
          <text :x="126 + bar.w" :y="bar.y + 18" fill="#666" font-size="12">{{ bar.value }}</text>
        </g>
      </template>
    </svg>
  </div>
</template>

<style scoped>
.chart-scroll {
  overflow-x: auto;
}

.chart {
  display: block;
  max-width: none;
}
</style>
