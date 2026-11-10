<script setup lang="ts">
import { useRouter } from 'vue-router'

const router = useRouter()
</script>

<template>
  <div class="stp-page report-jump">
    <header class="stp-page__header">
      <h1 class="stp-page__title">整车运输报表</h1>
    </header>
    <n-card class="jump-card" :bordered="false">
      <p>当月总量、准点、晚点、超时已并入运输监控页顶部。</p>
      <p>运单月报看发运与任务状态（按出库月）；承运商月报看准点考核（按到达月）。</p>
      <div class="jump-actions">
        <n-button type="primary" @click="router.push('/tracking')">打开运输监控</n-button>
        <n-button @click="router.push('/waybill-report')">运单月报</n-button>
        <n-button @click="router.push('/carrier-report')">承运商月报</n-button>
      </div>
    </n-card>
  </div>
</template>

<style scoped>
.jump-card {
  max-width: 640px;
  border: 1px solid #eeeeee !important;
  border-radius: 4px !important;
}

.jump-card p {
  margin: 0 0 8px;
  color: #2d3033;
  font-size: 14px;
  line-height: 22px;
}

.jump-card p + p {
  color: #999999;
  font-size: 12px;
}

.jump-actions {
  display: flex;
  gap: 8px;
  margin-top: 4px;
}
</style>
