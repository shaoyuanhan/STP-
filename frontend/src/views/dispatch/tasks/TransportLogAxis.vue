<script setup lang="ts">
/**
 * 发运任务详情 · 运输日志轴
 * 单条自上而下：标题（结果态）→ 来源 · 操作人 → 描述 → YYYY-MM-DD HH:mm:ss
 * n-timeline-item 的默认插槽位于 title 与 time 之间，所以插槽内必须先元信息、后描述。
 */
import { computed, ref } from 'vue'
import { datetime } from '@/utils/format'
import type { TaskStatusLog } from '@/types/api'
import { buildTransportLogs } from './transportLog'

const props = defineProps<{
  logs: TaskStatusLog[]
  carrierName?: string | null
}>()

const collapsed = ref(false)

const entries = computed(() => buildTransportLogs(props.logs, props.carrierName))
</script>

<template>
  <section class="drawer-section">
    <div class="drawer-section__header">
      <h3 class="stp-section-title drawer-section__title">运输日志轴</h3>
      <button
        v-if="entries.length"
        type="button"
        class="drawer-section__toggle"
        @click="collapsed = !collapsed"
      >
        {{ collapsed ? '展开' : '收起' }}
        <span class="drawer-section__arrow" :class="{ 'is-collapsed': collapsed }">▾</span>
      </button>
    </div>
    <div v-show="!collapsed">
      <n-timeline v-if="entries.length" class="drawer-section__timeline">
        <n-timeline-item
          v-for="item in entries"
          :key="item.key"
          :type="item.type"
          :title="item.title"
          :time="item.timeRaw ? datetime(item.timeRaw) : undefined"
        >
          <div class="tl-body">
            <div v-if="item.meta" class="tl-meta">{{ item.meta }}</div>
            <div v-if="item.description" class="tl-desc">{{ item.description }}</div>
            <n-image-group v-if="item.photos.length">
              <div class="tl-photos" :class="{ 'tl-photos--compact': item.photos.length >= 4 }">
                <n-image
                  v-for="(url, photoIndex) in item.photos"
                  :key="photoIndex"
                  :src="url"
                  :width="item.photos.length >= 4 ? 56 : 76"
                  :height="item.photos.length >= 4 ? 56 : 76"
                  object-fit="cover"
                  class="tl-photo"
                />
              </div>
            </n-image-group>
          </div>
        </n-timeline-item>
      </n-timeline>
      <div v-else class="drawer-section__empty">暂无运输日志</div>
    </div>
  </section>
</template>

<style scoped>
.drawer-section {
  margin-bottom: 20px;
}

.drawer-section__header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}

.drawer-section__title {
  margin: 0;
}

.drawer-section__timeline {
  padding: 4px 2px 0;
}

.drawer-section__toggle {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0;
  border: none;
  background: none;
  font-size: 14px;
  color: #666666;
  cursor: pointer;
}

.drawer-section__toggle:hover {
  color: #1890ff;
}

.drawer-section__arrow {
  display: inline-block;
  font-size: 12px;
  line-height: 1;
  transition: transform 0.2s;
}

.drawer-section__arrow.is-collapsed {
  transform: rotate(-90deg);
}

.tl-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tl-meta,
.tl-desc {
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 1.6;
  color: #666666;
}

.tl-desc {
  white-space: pre-line;
}

.tl-photos {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}

.tl-photo {
  border-radius: 4px;
  overflow: hidden;
  border: 1px solid #eeeeee;
  background: #fafafa;
}

.drawer-section__empty {
  padding: 12px 0;
  font-size: 14px;
  color: #999999;
}
</style>
