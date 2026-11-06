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
      <p>承运商考核不再在此展示。月汇总与在途列表、轨迹分开刷新。</p>
      <n-button type="primary" @click="router.push('/tracking')">打开运输监控</n-button>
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
</style>
