<script setup lang="ts">
/**
 * 承运商电子签列表。只看本承运商运单上的电子签，不混进运输任务表。
 */
import { h, onMounted, reactive, ref } from 'vue'
import type { DataTableColumns, SelectOption } from 'naive-ui'
import StatusTag from '@/components/StatusTag.vue'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import { fetchCarrierEsigns } from '@/services/portal'
import type { CarrierEsignRow } from '@/services/portal'
import { datetime } from '@/utils/format'

const loading = ref(false)
const list = ref<CarrierEsignRow[]>([])
const total = ref(0)
const query = reactive({
  page: 1,
  size: 10,
  task_no: '',
  order_no: '',
  sign_status: null as string | null,
})

const statusOptions: SelectOption[] = [
  { label: '签署中', value: 'WAIT_SIGN' },
  { label: '已完成', value: 'SIGNED' },
  { label: '已撤销', value: 'REVOKED' },
  { label: '已过期', value: 'EXPIRED' },
  { label: '已拒签', value: 'REJECTED' },
]

function kindOf(row: CarrierEsignRow) {
  const customer = String(row.sign_party || '').includes('客户')
  const suffix = String(row.task_no || row.esign_id || row.id || '').replace(/^FY/, '')
  return {
    id: `${customer ? 'ES-CUST-' : 'ES-DW-'}${suffix}`,
    type: customer ? '客户交接单' : '物流交接单',
    consignor: row.party_consignor || '-',
    carrier: row.party_carrier || '-',
    customer: row.party_customer || '-',
  }
}

const columns: DataTableColumns<CarrierEsignRow> = [
  {
    title: '电子签 ID',
    key: 'esign_id',
    width: 190,
    ellipsis: { tooltip: true },
    render: (row) => kindOf(row).id,
  },
  { title: '任务单号', key: 'task_no', width: 155, ellipsis: { tooltip: true }, render: (row) => row.task_no || '-' },
  { title: '订单号', key: 'order_no', width: 145, ellipsis: { tooltip: true }, render: (row) => row.order_no || '-' },
  { title: 'VIN', key: 'vin', width: 180, ellipsis: { tooltip: true }, render: (row) => row.vin || '-' },
  { title: '签署类型', key: 'sign_type', width: 120, render: (row) => kindOf(row).type },
  { title: '委托方', key: 'consignor', width: 160, ellipsis: { tooltip: true }, render: (row) => kindOf(row).consignor },
  { title: '承运商', key: 'carrier', width: 180, ellipsis: { tooltip: true }, render: (row) => kindOf(row).carrier },
  { title: '客户', key: 'signer_customer', width: 200, ellipsis: { tooltip: true }, render: (row) => kindOf(row).customer },
  {
    title: '签署状态',
    key: 'sign_status',
    width: 96,
    render: (row) => h(StatusTag, { type: 'esign', value: row.sign_status }),
  },
  {
    title: '签署时间',
    key: 'sign_time',
    width: 170,
    render: (row) => (row.sign_time ? datetime(row.sign_time) : '-'),
  },
]

async function load() {
  loading.value = true
  try {
    const result = await fetchCarrierEsigns({
      page: query.page,
      size: query.size,
      task_no: query.task_no.trim() || undefined,
      order_no: query.order_no.trim() || undefined,
      sign_status: query.sign_status || undefined,
    })
    list.value = result.list ?? []
    total.value = result.total ?? 0
  } finally {
    loading.value = false
  }
}

function search() {
  query.page = 1
  load()
}

function reset() {
  query.task_no = ''
  query.order_no = ''
  query.sign_status = null
  query.page = 1
  load()
}

onMounted(load)
</script>

<template>
  <div class="stp-page">
    <n-card class="query-card" :bordered="false">
      <QueryBar>
        <QueryField label="任务单号">
          <n-input v-model:value="query.task_no" clearable placeholder="请输入任务单号" @keydown.enter="search" />
        </QueryField>
        <QueryField label="订单号">
          <n-input v-model:value="query.order_no" clearable placeholder="请输入订单号" @keydown.enter="search" />
        </QueryField>
        <QueryField label="签署状态">
          <n-select v-model:value="query.sign_status" clearable placeholder="请选择签署状态" :options="statusOptions" />
        </QueryField>
        <template #actions>
          <n-button @click="reset">重置</n-button>
          <n-button type="primary" @click="search">查询</n-button>
        </template>
      </QueryBar>
    </n-card>

    <n-card class="table-card" :bordered="false">
      <div class="table-toolbar">
        <span class="table-toolbar__hint">共 {{ total }} 条电子签，仅本承运商运单</span>
      </div>
      <n-data-table
        remote
        size="small"
        :columns="columns"
        :data="list"
        :loading="loading"
        :row-key="(row: CarrierEsignRow) => row.id"
        :bordered="false"
        :scroll-x="1774"
      />
      <div class="page-pager">
        <n-pagination
          v-model:page="query.page"
          v-model:page-size="query.size"
          :item-count="total"
          :page-sizes="[10, 20, 50]"
          show-size-picker
          :suffix="() => `总数 ${total}`"
          @update:page="load"
          @update:page-size="() => { query.page = 1; load() }"
        />
      </div>
    </n-card>
  </div>
</template>

<style scoped>
.page-pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
  padding: 0 15px;
}
</style>
