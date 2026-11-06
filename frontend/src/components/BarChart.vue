<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

export interface BarSegment {
  label: string
  value: number
  color: string
}

export interface BarDatum {
  key: string
  label: string
  total: number
  active?: boolean
  segments: BarSegment[]
}

const props = defineProps<{ data: BarDatum[] }>()

const root = ref<HTMLElement | null>(null)
const width = ref(560)
const height = 196
const plotLeft = 32
const plotRight = 6
const plotTop = 16
const plotBottom = 164
const plotWidth = computed(() => width.value - plotLeft - plotRight)
const plotHeight = plotBottom - plotTop
let observer: ResizeObserver | null = null

onMounted(() => {
  if (!root.value) return
  const updateWidth = (value: number) => {
    width.value = Math.max(240, Math.round(value))
  }
  updateWidth(root.value.clientWidth)
  observer = new ResizeObserver((entries) => {
    const nextWidth = entries[0]?.contentRect.width
    if (nextWidth) updateWidth(nextWidth)
  })
  observer.observe(root.value)
})

onBeforeUnmount(() => observer?.disconnect())

const maxValue = computed(() => {
  const max = Math.max(0, ...props.data.map((item) => item.total))
  return Math.max(4, Math.ceil(max / 4) * 4)
})

const ticks = computed(() =>
  Array.from({ length: 5 }, (_, index) => {
    const value = (maxValue.value / 4) * index
    return {
      value,
      y: plotBottom - (value / maxValue.value) * plotHeight,
    }
  }),
)

const bars = computed(() => {
  const count = Math.max(props.data.length, 1)
  const gap = 10
  const barWidth = Math.max(14, (plotWidth.value - gap * (count - 1)) / count)

  return props.data.map((item, index) => {
    const x = plotLeft + index * (barWidth + gap)
    const centerX = x + barWidth / 2
    let cursorY = plotBottom
    const segments = item.segments
      .filter((segment) => segment.value > 0)
      .map((segment) => {
        const segmentHeight = (segment.value / maxValue.value) * plotHeight
        const y = cursorY - segmentHeight
        cursorY = y
        return {
          ...segment,
          x,
          y,
          width: barWidth,
          height: segmentHeight,
        }
      })

    return {
      ...item,
      centerX,
      bandX: x - 4,
      bandWidth: barWidth + 8,
      totalY: Math.max(12, plotBottom - (item.total / maxValue.value) * plotHeight - 8),
      segments,
    }
  })
})

const hasData = computed(() => props.data.some((item) => item.total > 0))
</script>

<template>
  <div ref="root" class="bar-chart">
    <svg
      v-if="hasData"
      :viewBox="`0 0 ${width} ${height}`"
      role="img"
      aria-label="近六个月发运量柱状图"
    >
      <g v-for="tick in ticks" :key="tick.value" class="bar-chart__grid">
        <line :x1="plotLeft" :x2="width - plotRight" :y1="tick.y" :y2="tick.y" />
        <text :x="plotLeft - 10" :y="tick.y + 4" text-anchor="end">{{ tick.value }}</text>
      </g>

      <g
        v-for="item in bars"
        :key="item.key"
        class="bar-chart__bar"
        :class="{ 'is-active': item.active }"
      >
        <rect
          v-if="item.active"
          class="bar-chart__active-band"
          :x="item.bandX"
          :y="10"
          :width="item.bandWidth"
          :height="154"
          rx="6"
        />
        <rect
          v-for="segment in item.segments"
          :key="segment.label"
          class="bar-chart__segment"
          :x="segment.x"
          :y="segment.y"
          :width="segment.width"
          :height="segment.height"
          :fill="segment.color"
          rx="2"
        >
          <title>{{ item.key }} · {{ segment.label }}：{{ segment.value }} 单</title>
        </rect>
        <text class="bar-chart__total" :x="item.centerX" :y="item.totalY" text-anchor="middle">
          {{ item.total }}
        </text>
        <text class="bar-chart__label" :x="item.centerX" :y="186" text-anchor="middle">
          {{ item.label }}
        </text>
      </g>
    </svg>
    <div v-else class="bar-chart__empty">暂无发运数据</div>
  </div>
</template>

<style scoped>
.bar-chart {
  width: 100%;
  min-width: 0;
}

.bar-chart svg {
  display: block;
  width: 100%;
  height: 196px;
}

.bar-chart__grid line {
  stroke: #eeeeee;
  stroke-width: 1;
}

.bar-chart__grid text {
  fill: #999999;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.bar-chart__active-band {
  fill: #f5f6fb;
}

.bar-chart__segment {
  transition: opacity 0.18s ease;
}

.bar-chart__bar:hover .bar-chart__segment {
  opacity: 0.82;
}

.bar-chart__total,
.bar-chart__label {
  fill: #666666;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.bar-chart__total {
  fill: #2d3033;
  font-weight: 600;
}

.bar-chart__bar.is-active .bar-chart__total,
.bar-chart__bar.is-active .bar-chart__label {
  fill: #1890ff;
  font-weight: 600;
}

.bar-chart__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 160px;
  color: #999999;
  font-size: 13px;
}
</style>
