<script setup lang="ts">
/**
 * 详情上下两块：该 VIN 上的物流电子签 / 客户电子签。
 * 用系统 DetailSection + n-data-table，不另写卡片/时间线样式。
 */
import { computed, h } from 'vue'
import type { DataTableColumns } from 'naive-ui'
import type { EsignFlow, EsignKindHint } from '@/services/esigns'
import { datetime } from '@/utils/format'
import StatusTag from '@/components/StatusTag.vue'
import DetailSection from '@/components/DetailSection.vue'

const props = defineProps<{
  loading?: boolean
  logistics: EsignFlow[]
  customer: EsignFlow[]
  logisticsRecord?: EsignKindHint | null
  customerRecord?: EsignKindHint | null
}>()

/** 客户单物流先签：优先记录上的物流签署时间，没有则取流转到「待客户签署」的时间 */
const customerLogisticsTime = computed(() => {
  if (props.customerRecord?.logistics_sign_time) return props.customerRecord.logistics_sign_time
  const step = props.customer.find((row) => row.sign_status === '深向-物流-客户:待客户签署')
  return step?.event_time || null
})

const flowColumns: DataTableColumns<EsignFlow> = [
  { title: '时间', key: 'event_time', width: 170, render: (row) => datetime(row.event_time) },
  { title: '电子签 ID', key: 'esign_id', ellipsis: { tooltip: true } },
  {
    title: '签署状态',
    key: 'sign_status',
    width: 220,
    render: (row) => h(StatusTag, { type: 'esign', value: row.sign_status }),
  },
]
</script>

<template>
  <n-spin :show="loading">
    <DetailSection title="物流电子签" :column="2">
      <template v-if="logisticsRecord">
        <n-descriptions-item label="电子签 ID">
          <span class="esign-id">{{ logisticsRecord.esign_id || '-' }}</span>
        </n-descriptions-item>
        <n-descriptions-item label="签署状态">
          <StatusTag type="esign" :value="logisticsRecord.sign_status" />
        </n-descriptions-item>
        <n-descriptions-item label="委托方">{{ logisticsRecord.party_consignor || '-' }}</n-descriptions-item>
        <n-descriptions-item label="承运商">{{ logisticsRecord.party_carrier || '-' }}</n-descriptions-item>
        <n-descriptions-item label="发起时间">{{ datetime(logisticsRecord.initiate_time) }}</n-descriptions-item>
        <n-descriptions-item label="物流签署时间">{{ datetime(logisticsRecord.logistics_sign_time) }}</n-descriptions-item>
      </template>
      <n-descriptions-item v-else label="签署信息" :span="2">
        <span class="muted">暂无物流电子签</span>
      </n-descriptions-item>
    </DetailSection>
    <n-data-table
      size="small"
      :columns="flowColumns"
      :data="logistics"
      :pagination="false"
      :bordered="false"
    >
      <template #empty>
        <n-empty description="暂无物流电子签流转" :show-icon="false" />
      </template>
    </n-data-table>

    <DetailSection title="客户电子签" :column="2">
      <template v-if="customerRecord">
        <n-descriptions-item label="电子签 ID">
          <span class="esign-id">{{ customerRecord.esign_id || '-' }}</span>
        </n-descriptions-item>
        <n-descriptions-item label="签署状态">
          <StatusTag type="esign" :value="customerRecord.sign_status" />
        </n-descriptions-item>
        <n-descriptions-item label="委托方">{{ customerRecord.party_consignor || '-' }}</n-descriptions-item>
        <n-descriptions-item label="承运商">{{ customerRecord.party_carrier || '-' }}</n-descriptions-item>
        <n-descriptions-item label="客户">{{ customerRecord.party_customer || '-' }}</n-descriptions-item>
        <n-descriptions-item label="发起时间">{{ datetime(customerRecord.initiate_time) }}</n-descriptions-item>
        <n-descriptions-item label="物流签署时间">{{ datetime(customerLogisticsTime) }}</n-descriptions-item>
        <n-descriptions-item label="客户签署时间">{{ datetime(customerRecord.customer_sign_time) }}</n-descriptions-item>
      </template>
      <n-descriptions-item v-else label="签署信息" :span="2">
        <span class="muted">暂无客户电子签</span>
      </n-descriptions-item>
    </DetailSection>
    <n-data-table
      size="small"
      :columns="flowColumns"
      :data="customer"
      :pagination="false"
      :bordered="false"
    >
      <template #empty>
        <n-empty description="暂无客户电子签流转" :show-icon="false" />
      </template>
    </n-data-table>
  </n-spin>
</template>

<style scoped>
.muted {
  color: #999999;
}

/* 32 位hex ID 无自然断点，摘要里允许任意断行保证全号可见可复制 */
.esign-id {
  word-break: break-all;
}
</style>
