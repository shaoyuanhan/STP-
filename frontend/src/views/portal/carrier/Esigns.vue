<script setup lang="ts">
/**
 * 承运商电子签列表。只看本承运商运单上的电子签，不混进运输任务表。
 */
import { computed, h, onMounted, reactive, ref } from 'vue'
import { NButton, useMessage } from 'naive-ui'
import type { DataTableColumns, SelectOption } from 'naive-ui'
import StatusTag from '@/components/StatusTag.vue'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import DetailSection from '@/components/DetailSection.vue'
import EsignFlowSections from '@/components/EsignFlowSections.vue'
import { fetchCarrierEsigns } from '@/services/portal'
import type { CarrierEsignRow } from '@/services/portal'
import { fetchEsignFlow, pickKindHeader, splitEsignFlows } from '@/services/esigns'
import type { EsignFlow } from '@/services/esigns'

const message = useMessage()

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
  { label: '深向-物流:待物流签署', value: '深向-物流:待物流签署' },
  { label: '深向-物流:已完成签署', value: '深向-物流:已完成签署' },
  { label: '深向-物流-客户:待客户签署', value: '深向-物流-客户:待客户签署' },
  { label: '深向-物流-客户:待物流签署', value: '深向-物流-客户:待物流签署' },
  { label: '已完成签署', value: '已完成签署' },
  { label: '已过期/已废弃', value: '已过期/已废弃' },
]

function kindOf(row: CarrierEsignRow) {
  return {
    consignor: row.party_consignor || '-',
    carrier: row.party_carrier || '-',
    customer: row.party_customer || '-',
  }
}

const columns: DataTableColumns<CarrierEsignRow> = [
  { title: 'VIN', key: 'vin', width: 180, ellipsis: { tooltip: true }, render: (row) => row.vin || '-' },
  { title: '任务单号', key: 'task_no', width: 155, ellipsis: { tooltip: true }, render: (row) => row.task_no || '-' },
  { title: '订单号', key: 'order_no', width: 145, ellipsis: { tooltip: true }, render: (row) => row.order_no || '-' },
  { title: '委托方', key: 'consignor', width: 160, ellipsis: { tooltip: true }, render: (row) => kindOf(row).consignor },
  { title: '承运商', key: 'carrier', width: 180, ellipsis: { tooltip: true }, render: (row) => kindOf(row).carrier },
  { title: '客户', key: 'signer_customer', width: 200, ellipsis: { tooltip: true }, render: (row) => kindOf(row).customer },
  {
    title: '签署状态',
    key: 'sign_status',
    width: 220,
    render: (row) =>
      row.sign_status
        ? h(StatusTag, { type: 'esign', value: row.sign_status })
        : '-',
  },
  {
    title: '操作',
    key: 'actions',
    width: 100,
    align: 'center',
    fixed: 'right',
    render: (row) =>
      h(
        NButton,
        { size: 'small', quaternary: true, type: 'primary', onClick: () => openDetail(row) },
        { default: () => '详情' },
      ),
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

const showDrawer = ref(false)
const selectedRow = ref<CarrierEsignRow | null>(null)
const flows = ref<EsignFlow[]>([])
const vinRecords = ref<CarrierEsignRow[]>([])
const flowLoading = ref(false)

async function openDetail(row: CarrierEsignRow) {
  selectedRow.value = row
  flows.value = []
  vinRecords.value = []
  showDrawer.value = true
  if (!row.vin) return
  flowLoading.value = true
  try {
    const [flowRows, page] = await Promise.all([
      fetchEsignFlow(row.vin),
      fetchCarrierEsigns({ vin: row.vin, page: 1, size: 100, ungrouped: 1 }),
    ])
    flows.value = flowRows
    const listed = page.list ?? []
    const extras = flowRows.map((item) => ({
      esign_id: item.esign_id,
      sign_status: item.record_status || item.sign_status,
      party_customer: item.party_customer,
      sign_party: item.sign_party,
      sign_type: item.sign_type,
    }))
    vinRecords.value = [...listed, ...extras] as CarrierEsignRow[]
  } catch (error) {
    message.error(error instanceof Error ? error.message : '流转记录加载失败')
  } finally {
    flowLoading.value = false
  }
}

const splitFlows = computed(() => splitEsignFlows(flows.value, vinRecords.value))
const logisticsHeader = computed(() => pickKindHeader(vinRecords.value, flows.value, 'logistics'))
const customerHeader = computed(() => pickKindHeader(vinRecords.value, flows.value, 'customer'))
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
      <n-data-table
        remote
        size="small"
        :columns="columns"
        :data="list"
        :loading="loading"
        :row-key="(row: CarrierEsignRow) => row.vin || String(row.id)"
        :bordered="false"
        :scroll-x="1280"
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

    <n-drawer v-model:show="showDrawer" :width="'min(860px, 94vw)'" placement="right">
      <n-drawer-content :title="`电子签详情 · ${selectedRow?.vin || ''}`" closable :native-scrollbar="false">
        <div v-if="selectedRow" class="esign-detail">
          <DetailSection title="关联任务" :column="2">
            <n-descriptions-item label="任务单号">{{ selectedRow.task_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="订单号">{{ selectedRow.order_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="发运申请号">{{ selectedRow.apply_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="VIN">{{ selectedRow.vin || '-' }}</n-descriptions-item>
            <n-descriptions-item label="任务状态" :span="2">
              <StatusTag v-if="selectedRow.task_status" type="task" :value="selectedRow.task_status" />
              <span v-else>-</span>
            </n-descriptions-item>
          </DetailSection>
          <EsignFlowSections
            :loading="flowLoading"
            :logistics="splitFlows.logistics"
            :customer="splitFlows.customer"
            :logistics-record="logisticsHeader"
            :customer-record="customerHeader"
          />
        </div>
      </n-drawer-content>
    </n-drawer>
  </div>
</template>

<style scoped>
.esign-status-cell {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.page-pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
  padding: 0 15px;
}

</style>
