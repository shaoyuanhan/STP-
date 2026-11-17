<script setup lang="ts">
/**
 * 司机端承运商选择面板（登录时选择 / 已登录时切换）
 * 展示承运商名称、司机姓名与进行中任务数，有在途单的排前面并标注。
 */
import { computed } from 'vue'
import type { DriverCarrierOption } from '@/services/portal'

const props = withDefaults(
  defineProps<{
    show: boolean
    carriers: DriverCarrierOption[]
    current?: number | null
    title?: string
    loading?: boolean
  }>(),
  { current: null, title: '选择所属承运商', loading: false }
)

const emit = defineEmits<{
  (e: 'select', carrierId: number): void
  (e: 'close'): void
}>()

const sorted = computed(() =>
  [...props.carriers].sort((a, b) => {
    if (b.active_task_count !== a.active_task_count) return b.active_task_count - a.active_task_count
    return a.carrier_id - b.carrier_id
  })
)
</script>

<template>
  <Transition name="sheet">
    <div
      v-if="show"
      class="sheet"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
      @click.self="emit('close')"
    >
      <div class="sheet__panel">
        <div class="sheet__head">
          <span class="sheet__title">{{ title }}</span>
          <button type="button" class="sheet__close" @click="emit('close')">关闭</button>
        </div>
        <p class="sheet__tip">同一手机号在多家承运商有档案时，选择要进入的一家</p>
        <button
          v-for="item in sorted"
          :key="item.carrier_id"
          type="button"
          class="sheet__item"
          :class="{ 'is-on': current === item.carrier_id }"
          :disabled="loading"
          @click="emit('select', item.carrier_id)"
        >
          <span class="sheet__row">
            <span class="sheet__name">{{ item.carrier_name || `承运商 #${item.carrier_id}` }}</span>
            <span v-if="item.active_task_count" class="sheet__badge">在途 {{ item.active_task_count }}</span>
            <span v-else-if="current === item.carrier_id" class="sheet__badge sheet__badge--muted">当前</span>
          </span>
          <span class="sheet__meta">{{ item.driver_name }}</span>
        </button>
        <p v-if="!sorted.length" class="sheet__empty">暂无可进入的承运商</p>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.sheet {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  background: rgba(0, 0, 0, 0.45);
  overscroll-behavior: contain;
}
.sheet__panel {
  width: 100%;
  max-width: 360px;
  max-height: 100%;
  padding: 16px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #ffffff;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.12);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.sheet__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 12px;
  border-bottom: 1px solid #eeeeee;
}
.sheet__title {
  color: #2d3033;
  font-size: 15px;
  font-weight: 600;
}
.sheet__close {
  min-width: 40px;
  min-height: 32px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #666666;
  font-size: 13px;
  cursor: pointer;
  touch-action: manipulation;
}
.sheet__close:hover {
  background: #f5f6fb;
  color: #1890ff;
}
.sheet__close:focus-visible,
.sheet__item:focus-visible {
  outline: 2px solid #1890ff;
  outline-offset: 2px;
}
.sheet__tip {
  margin: 12px 0;
  color: #666666;
  font-size: 12px;
  line-height: 1.6;
}
.sheet__item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  margin-bottom: 8px;
  padding: 12px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #ffffff;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
}
.sheet__item:hover {
  border-color: #1890ff;
}
.sheet__item.is-on {
  border-color: #1890ff;
  background: #e6f7ff;
}
.sheet__item:disabled {
  opacity: 0.6;
  cursor: default;
}
.sheet__row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sheet__name {
  flex: 1;
  min-width: 0;
  color: #2d3033;
  font-size: 14px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.sheet__badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 4px;
  background: #1890ff;
  color: #ffffff;
  font-size: 11px;
}
.sheet__badge--muted {
  background: #eeeeee;
  color: #666666;
}
.sheet__meta {
  color: #666666;
  font-size: 12px;
}
.sheet__empty {
  margin: 16px 0 8px;
  color: #999999;
  font-size: 13px;
  text-align: center;
}
.sheet-enter-active,
.sheet-leave-active {
  transition: opacity 0.18s ease;
}
.sheet-enter-active .sheet__panel,
.sheet-leave-active .sheet__panel {
  transition: transform 0.18s ease;
}
.sheet-enter-from,
.sheet-leave-to {
  opacity: 0;
}
.sheet-enter-from .sheet__panel,
.sheet-leave-to .sheet__panel {
  transform: translateY(8px);
}
@media (prefers-reduced-motion: reduce) {
  .sheet-enter-active,
  .sheet-leave-active,
  .sheet-enter-active .sheet__panel,
  .sheet-leave-active .sheet__panel {
    transition: none;
  }
}
</style>
