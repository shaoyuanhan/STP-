<script setup lang="ts">
/**
 * 详情分区（标准化纯 CSS Grid 描述网格）
 *
 * 用法（完全兼容 n-descriptions-item 声明方式）：
 *   <DetailSection title="基础信息" :column="2">
 *     <n-descriptions-item label="客户">{{ task.customer_name }}</n-descriptions-item>
 *     <n-descriptions-item label="备注" :span="2">{{ task.remark }}</n-descriptions-item>
 *   </DetailSection>
 *
 * 工程化特性：
 *   1. 使用 CSS Grid `repeat(N, labelWidth minmax(0, 1fr))` 强制绝对等宽列，彻底消除 table 布局的左右不等宽与中轴错位；
 *   2. 自动行填充：当奇数项后紧跟跨列长字段，或末行未满列时，自动延展前一项/末项占满剩余列，无空白缺口、无半行错位；
 *   3. 兼容右侧操作插槽 `#extra` 及 `column / size / bordered / labelPlacement / labelStyle` 全部既有属性。
 */

import { Comment, Fragment, computed, defineComponent, h, useSlots } from 'vue'
import type { CSSProperties, VNode, VNodeChild } from 'vue'

const props = withDefaults(
  defineProps<{
    /** 分区标题 */
    title: string
    /** 描述栅格列数 */
    column?: number
    /** 尺寸 */
    size?: 'small' | 'medium' | 'large'
    /** 是否显示边框 */
    bordered?: boolean
    /** label 位置 */
    labelPlacement?: 'left' | 'top'
    /** label 单元格样式（默认浅灰背景、136px 固定宽、不换行） */
    labelStyle?: CSSProperties
  }>(),
  {
    column: 3,
    size: 'small',
    bordered: true,
    labelPlacement: 'left',
    labelStyle: () => ({ width: '152px', background: '#f7f8fa', whiteSpace: 'nowrap' }),
  },
)

const slots = useSlots()

interface ParsedItem {
  key: string | number
  label: VNodeChild
  content: VNodeChild
  span: number
  labelStyle?: CSSProperties
  contentStyle?: CSSProperties
}

function flattenVNodes(nodes: VNode[] | undefined, out: VNode[] = []): VNode[] {
  if (!nodes) return out
  for (const node of nodes) {
    if (!node || node.type === Comment) continue
    if (node.type === Fragment && Array.isArray(node.children)) {
      flattenVNodes(node.children as VNode[], out)
      continue
    }
    out.push(node)
  }
  return out
}

function extractItems(nodes: VNode[], colCount: number): ParsedItem[] {
  const flat = flattenVNodes(nodes)
  const raw: ParsedItem[] = []
  flat.forEach((vnode, index) => {
    const vProps = (vnode.props ?? {}) as Record<string, unknown>
    const vChildren = vnode.children as
      | { default?: () => VNodeChild; label?: () => VNodeChild }
      | VNodeChild
      | null
    const hasLabelProp = 'label' in vProps
    const hasLabelSlot = Boolean(vChildren && typeof vChildren === 'object' && !Array.isArray(vChildren) && 'label' in vChildren)
    if (!hasLabelProp && !hasLabelSlot) return

    const label = hasLabelSlot
      ? (vChildren as { label: () => VNodeChild }).label()
      : (vProps.label as VNodeChild)
    const content = vChildren && typeof vChildren === 'object' && !Array.isArray(vChildren) && 'default' in vChildren && typeof vChildren.default === 'function'
      ? vChildren.default()
      : (vChildren as VNodeChild)
    const rawSpan = Number(vProps.span ?? 1)
    const span = Number.isFinite(rawSpan) && rawSpan >= 1
      ? Math.min(colCount, Math.floor(rawSpan))
      : 1

    raw.push({
      key: (vnode.key as string | number | null) ?? index,
      label,
      content,
      span,
      labelStyle: (vProps.labelStyle ?? vProps['label-style']) as CSSProperties | undefined,
      contentStyle: (vProps.contentStyle ?? vProps['content-style']) as CSSProperties | undefined,
    })
  })

  // 自动行填充：跨列项若当前行放不下，自动延展前一项填满当前行并让跨列项从第 1 列起新行；末行未满自动补齐
  let cursor = 0
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i]
    const remaining = colCount - cursor
    if (item.span > remaining && i > 0) {
      raw[i - 1].span += remaining
      cursor = 0
    }
    cursor += item.span
    if (cursor >= colCount) cursor = 0
  }
  if (raw.length > 0 && cursor > 0 && cursor < colCount) {
    raw[raw.length - 1].span += colCount - cursor
  }
  return raw
}

const colCount = computed(() => Math.max(1, Math.floor(props.column || 1)))

const resolvedLabelWidth = computed(() => {
  const w = props.labelStyle?.width
  if (typeof w === 'number') return `${w}px`
  if (typeof w === 'string' && w.trim()) return w.trim()
  return '152px'
})

const gridStyle = computed<CSSProperties>(() => ({
  '--detail-col-count': String(colCount.value),
  '--detail-label-width': resolvedLabelWidth.value,
}) as CSSProperties)

const DetailGridBody = defineComponent({
  name: 'DetailGridBody',
  setup() {
    return () => {
      const items = extractItems(slots.default?.() ?? [], colCount.value)
      if (props.labelPlacement === 'top') {
        return h(
          'div',
          {
            class: [
              'detail-grid',
              'detail-grid--top',
              `detail-grid--${props.size}`,
              props.bordered && 'detail-grid--bordered',
            ],
            style: gridStyle.value,
          },
          items.map((item) =>
            h(
              'div',
              {
                key: item.key,
                class: 'detail-grid__cell-top',
                style: { gridColumn: `span ${item.span}` },
              },
              [
                h('div', { class: 'detail-grid__label', style: { ...props.labelStyle, ...item.labelStyle, width: 'auto' } }, [item.label]),
                h('div', { class: 'detail-grid__value', style: item.contentStyle }, [item.content]),
              ],
            ),
          ),
        )
      }

      const cells: VNode[] = []
      for (const item of items) {
        const valueTrackSpan = item.span * 2 - 1
        cells.push(
          h(
            'div',
            {
              key: `${String(item.key)}-l`,
              class: 'detail-grid__label',
              style: { ...props.labelStyle, ...item.labelStyle, width: undefined },
            },
            [item.label],
          ),
          h(
            'div',
            {
              key: `${String(item.key)}-v`,
              class: 'detail-grid__value',
              style: {
                ...item.contentStyle,
                gridColumn: valueTrackSpan > 1 ? `span ${valueTrackSpan}` : undefined,
              },
            },
            [item.content],
          ),
        )
      }
      return h(
        'div',
        {
          class: [
            'detail-grid',
            `detail-grid--${props.size}`,
            props.bordered && 'detail-grid--bordered',
          ],
          style: gridStyle.value,
        },
        cells,
      )
    }
  },
})
</script>

<template>
  <section class="detail-section">
    <div class="detail-section__header">
      <span class="detail-section__bar"></span>
      <h3 class="detail-section__title">{{ title }}</h3>
      <div class="detail-section__extra">
        <slot name="extra" />
      </div>
    </div>
    <DetailGridBody />
  </section>
</template>

<style scoped>
.detail-section {
  margin-bottom: 20px;
}

.detail-section__header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}

.detail-section__bar {
  flex: none;
  width: 4px;
  height: 16px;
  border-radius: 2px;
  background: #1890ff;
}

.detail-section__title {
  margin: 0;
  font-size: 14px;
  font-weight: 900;
  color: #2d3033;
  line-height: 1.4;
}

.detail-section__extra {
  margin-left: auto;
}

.detail-section :deep(.detail-grid) {
  display: grid;
  grid-template-columns: repeat(var(--detail-col-count, 2), var(--detail-label-width, 152px) minmax(0, 1fr));
  width: 100%;
  box-sizing: border-box;
  border-radius: 3px;
  overflow: hidden;
}

.detail-section :deep(.detail-grid--top) {
  grid-template-columns: repeat(var(--detail-col-count, 2), minmax(0, 1fr));
}

.detail-section :deep(.detail-grid--bordered) {
  border-top: 1px solid #efeff5;
  border-left: 1px solid #efeff5;
}

.detail-section :deep(.detail-grid__label) {
  display: flex;
  align-items: center;
  padding: 8px 12px;
  background: #f7f8fa;
  color: #666666;
  font-size: 14px;
  line-height: 1.5;
  white-space: nowrap;
  box-sizing: border-box;
}

.detail-section :deep(.detail-grid__value) {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  min-width: 0;
  padding: 8px 12px;
  background: #ffffff;
  color: #333639;
  font-size: 14px;
  line-height: 1.5;
  word-break: break-word;
  overflow-wrap: anywhere;
  box-sizing: border-box;
}

.detail-section :deep(.detail-grid--medium .detail-grid__label),
.detail-section :deep(.detail-grid--medium .detail-grid__value) {
  padding: 10px 14px;
}

.detail-section :deep(.detail-grid--large .detail-grid__label),
.detail-section :deep(.detail-grid--large .detail-grid__value) {
  padding: 12px 16px;
}

.detail-section :deep(.detail-grid--bordered .detail-grid__label),
.detail-section :deep(.detail-grid--bordered .detail-grid__value) {
  border-right: 1px solid #efeff5;
  border-bottom: 1px solid #efeff5;
}

.detail-section :deep(.detail-grid__cell-top) {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
</style>
