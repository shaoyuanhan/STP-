<script setup lang="ts">
/**
 * 电子签台账（契约 5.7 /api/esign-records，snake_case）
 *
 * - 筛选：电子签 ID / 任务单号 / 订单号 / VIN / 承运商（下拉可搜） / 客户（名称模糊） / 签署状态 / 运单状态 / 发运申请号（展开）
 * - 列表：一行一个 VIN。签署状态取当前未废弃客户单，否则取未废弃物流单。
 * - 详情抽屉：关联任务 + 该 VIN 上物流/客户全部电子签（含已废弃上一张）
 */
import { computed, h, onActivated, onMounted, reactive, ref } from 'vue'
import { useMessage, NButton } from 'naive-ui'
import type { DataTableColumns, PaginationProps, SelectOption } from 'naive-ui'
import { exportEsignRecords, fetchEsignFlow, fetchEsignPartyCarriers, listEsignRecords, pickKindHeader, splitEsignFlows } from '@/services/esigns'
import type { EsignFlow, EsignRow } from '@/services/esigns'
import type { EsignQuery, EsignStatus, TaskStatus } from '@/types/api'
import { useDictionaryStore } from '@/stores/dictionary'
import { datetime } from '@/utils/format'
import StatusTag from '@/components/StatusTag.vue'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import DetailSection from '@/components/DetailSection.vue'
import EsignFlowSections from '@/components/EsignFlowSections.vue'
import { can } from '@/services/portal'

const message = useMessage()
const dictStore = useDictionaryStore()
const filterExpanded = ref(false)

// ---- 筛选 ----
const filters = reactive({
  esign_id: '',
  task_no: '',
  vin: '',
  order_no: '',
  apply_no: '',
  sign_status: null as EsignStatus | null,
  task_status: null as TaskStatus | null,
  consignor: '',
  carrier: null as string | null,
  signer_customer: '',
})

const signStatusOptions = computed<SelectOption[]>(() => [
  { label: '深向-物流:待物流签署', value: '深向-物流:待物流签署' },
  { label: '深向-物流:已完成签署', value: '深向-物流:已完成签署' },
  { label: '深向-物流-客户:待客户签署', value: '深向-物流-客户:待客户签署' },
  { label: '深向-物流-客户:待物流签署', value: '深向-物流-客户:待物流签署' },
  { label: '已完成签署', value: '已完成签署' },
  { label: '已过期/已废弃', value: '已过期/已废弃' },
])

const waybillStatusOptions = computed<SelectOption[]>(() =>
  dictStore.taskStatusOptions.map((option) => ({ label: option.label, value: option.value })),
)

const carrierOptions = ref<SelectOption[]>([])

async function loadCarrierOptions() {
  try {
    const names = await fetchEsignPartyCarriers()
    const unique = [...new Set((names ?? []).map((name) => String(name).trim()).filter(Boolean))]
    carrierOptions.value = unique.map((name) => ({ label: name, value: name }))
  } catch {
    carrierOptions.value = []
  }
}

/** 签署方只读电子签记录上 CRM 下发的名称。还没到客户步骤时客户为空。 */
function signerRoles(row: EsignRow) {
  return {
    consignor: row.party_consignor || '-',
    carrier: row.party_carrier || '-',
    customer: row.party_customer || '—',
  }
}

// ---- 列表（手动分页） ----
const loading = ref(false)
const loadError = ref<string | null>(null)
const rows = ref<EsignRow[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(10)

/** 最近一次查询条件（导出复用，保证与列表口径一致） */
const lastQuery = ref<EsignQuery>({})

let loadSeq = 0

async function loadPage() {
  const seq = ++loadSeq
  loading.value = true
  loadError.value = null
  try {
    const query: EsignQuery = {
      page: page.value,
      size: pageSize.value,
      esign_id: filters.esign_id.trim() || undefined,
      task_no: filters.task_no.trim() || undefined,
      vin: filters.vin.trim() || undefined,
      order_no: filters.order_no.trim() || undefined,
      apply_no: filters.apply_no.trim() || undefined,
      sign_status: filters.sign_status ?? undefined,
      task_status: filters.task_status ?? undefined,
      consignor: filters.consignor.trim() || undefined,
      carrier: filters.carrier?.trim() || undefined,
      signer_customer: filters.signer_customer.trim() || undefined,
    }
    lastQuery.value = { ...query }
    const result = await listEsignRecords(query)
    if (seq !== loadSeq) return
    rows.value = result?.list ?? []
    total.value = result?.total ?? 0
  } catch (error) {
    if (seq !== loadSeq) return
    loadError.value = error instanceof Error ? error.message : String(error)
    rows.value = []
    total.value = 0
  } finally {
    if (seq === loadSeq) loading.value = false
  }
  if (seq !== loadSeq) return
  // 抽屉打开时同步最新行数据
  if (selectedVin.value) {
    selectedRow.value = rows.value.find((row) => row.vin === selectedVin.value) ?? selectedRow.value
  }
}

function handleSearch() {
  page.value = 1
  loadPage()
}

function handleReset() {
  filters.esign_id = ''
  filters.task_no = ''
  filters.vin = ''
  filters.order_no = ''
  filters.apply_no = ''
  filters.sign_status = null
  filters.task_status = null
  filters.consignor = ''
  filters.carrier = null
  filters.signer_customer = ''
  page.value = 1
  loadPage()
}

function handlePageChange(next: number) {
  page.value = next
  loadPage()
}

function handlePageSizeChange(next: number) {
  pageSize.value = next
  page.value = 1
  loadPage()
}

// ---- 导出（按最近一次查询条件导出全量，不受分页影响） ----
const exporting = ref(false)

async function handleExport() {
  if (exporting.value) return
  exporting.value = true
  try {
    const filename = await exportEsignRecords(lastQuery.value)
    message.success(`已导出：${filename}`)
  } catch (error) {
    message.error(error instanceof Error ? error.message : '导出失败，请稍后重试')
  } finally {
    exporting.value = false
  }
}

/** 行 key（后端返回主键 id） */
function rowKey(row: EsignRow): string {
  return row.vin || String(row.id ?? 0)
}

const pagination = computed<PaginationProps>(() => ({
  page: page.value,
  pageSize: pageSize.value,
  itemCount: total.value,
  pageSizes: [10, 20, 50, 100],
  showSizePicker: true,
  showQuickJumper: true,
  suffix: () => `总数 ${total.value}`,
  onChange: handlePageChange,
  onUpdatePageSize: handlePageSizeChange,
}))

// ---- 详情抽屉 ----
const showDrawer = ref(false)
const selectedVin = ref<string | null>(null)
const selectedRow = ref<EsignRow | null>(null)
const flows = ref<EsignFlow[]>([])
const vinRecords = ref<EsignRow[]>([])
const flowLoading = ref(false)

async function openDetail(row: EsignRow) {
  selectedVin.value = row.vin || null
  selectedRow.value = row
  flows.value = []
  vinRecords.value = []
  showDrawer.value = true
  if (!row.vin) return
  flowLoading.value = true
  try {
    const [flowRows, page] = await Promise.all([
      fetchEsignFlow(row.vin),
      listEsignRecords({ vin: row.vin, page: 1, size: 100, ungrouped: 1 }),
    ])
    flows.value = flowRows
    const listed = page?.list ?? []
    const extras = flowRows.map((item) => ({
      esign_id: item.esign_id,
      sign_status: item.record_status || item.sign_status,
      party_customer: item.party_customer,
      sign_party: item.sign_party,
      sign_type: item.sign_type,
    }))
    vinRecords.value = [...listed, ...extras] as EsignRow[]
  } catch (error) {
    message.error(error instanceof Error ? error.message : '流转记录加载失败')
  } finally {
    flowLoading.value = false
  }
}

const splitFlows = computed(() => splitEsignFlows(flows.value, vinRecords.value))
const logisticsHeader = computed(() => pickKindHeader(vinRecords.value, flows.value, 'logistics'))
const customerHeader = computed(() => pickKindHeader(vinRecords.value, flows.value, 'customer'))

const columns = computed<DataTableColumns<EsignRow>>(() => [
  {
    title: '序号',
    key: '__index',
    width: 60,
    align: 'center',
    fixed: 'left',
    render: (_row, index) => (page.value - 1) * pageSize.value + index + 1,
  },
  { title: 'VIN', key: 'vin', width: 185, resizable: true, fixed: 'left', ellipsis: { tooltip: true } },
  {
    title: '任务单号',
    key: 'task_no',
    width: 155,
    resizable: true,
    ellipsis: { tooltip: true },
    render: (row) => row.task_no || '-',
  },
  {
    title: '订单号',
    key: 'order_no',
    width: 145,
    resizable: true,
    ellipsis: { tooltip: true },
    render: (row) => row.order_no || '-',
  },
  {
    title: '发运申请号',
    key: 'apply_no',
    width: 145,
    resizable: true,
    ellipsis: { tooltip: true },
    render: (row) => row.apply_no || '-',
  },
  {
    title: '委托方',
    key: 'signer_consignor',
    width: 160,
    resizable: true,
    ellipsis: { tooltip: true },
    render: (row) => signerRoles(row).consignor,
  },
  {
    title: '承运商',
    key: 'signer_carrier',
    width: 170,
    resizable: true,
    ellipsis: { tooltip: true },
    render: (row) => signerRoles(row).carrier,
  },
  {
    title: '客户',
    key: 'signer_customer',
    width: 170,
    resizable: true,
    ellipsis: { tooltip: true },
    render: (row) => signerRoles(row).customer,
  },
  {
    title: '发起时间',
    key: 'initiate_time',
    width: 170,
    resizable: true,
    render: (row) => datetime(row.initiate_time),
  },
  {
    title: '签署状态',
    key: 'sign_status',
    width: 220,
    resizable: true,
    render: (row) =>
      row.sign_status
        ? h(StatusTag, { type: 'esign', value: row.sign_status })
        : h('span', { class: 'esign-muted' }, '—'),
  },
  {
    title: '任务状态',
    key: 'task_status',
    width: 112,
    resizable: true,
    render: (row) =>
      row.task_status
        ? h(StatusTag, { type: 'task', value: row.task_status })
        : h('span', { class: 'esign-muted' }, '-'),
  },
  {
    title: '操作',
    key: 'actions',
    width: 100,
    align: 'center',
    resizable: true,
    fixed: 'right',
    render: (row) => {
      return h(
        'div',
        { class: 'action-buttons' },
        h(
          NButton,
          { size: 'small', quaternary: true, type: 'primary', onClick: () => openDetail(row) },
          { default: () => '详情' },
        ),
      )
    },
  },
])

let skipFirstActivation = false

onMounted(() => {
  skipFirstActivation = true
  dictStore.ensureLoaded().catch(() => {})
  loadCarrierOptions()
  loadPage()
})

// keep-alive 首次插入会同时走 onMounted。切回页签时再刷新列表。
onActivated(() => {
  if (skipFirstActivation) {
    skipFirstActivation = false
    return
  }
  loadPage()
})
</script>

<template>
  <div class="stp-page esign">
    <!-- 筛选 -->
    <n-card class="query-card" :bordered="false">
      <QueryBar>
        <QueryField label="电子签 ID">
          <n-input
            v-model:value="filters.esign_id"
            clearable
            placeholder="请输入电子签 ID"
            @keyup.enter="handleSearch"
          />
        </QueryField>
        <QueryField label="任务单号">
          <n-input
            v-model:value="filters.task_no"
            clearable
            placeholder="请输入任务单号（FY 开头）"
            @keyup.enter="handleSearch"
          />
        </QueryField>
        <QueryField label="订单号">
          <n-input
            v-model:value="filters.order_no"
            clearable
            placeholder="请输入订单号"
            @keyup.enter="handleSearch"
          />
        </QueryField>
        <QueryField label="VIN">
          <n-input
            v-model:value="filters.vin"
            clearable
            placeholder="请输入 17 位车架号"
            @keyup.enter="handleSearch"
          />
        </QueryField>
        <QueryField label="承运商">
          <n-select
            v-model:value="filters.carrier"
            clearable
            filterable
            placeholder="请选择承运商"
            :options="carrierOptions"
          />
        </QueryField>
        <QueryField label="客户">
          <n-input
            v-model:value="filters.signer_customer"
            clearable
            placeholder="请输入客户"
            @keyup.enter="handleSearch"
          />
        </QueryField>
        <QueryField label="签署状态">
          <n-select
            v-model:value="filters.sign_status"
            clearable
            placeholder="请选择签署状态"
            :options="signStatusOptions"
          />
        </QueryField>
        <QueryField label="运单状态">
          <n-select
            v-model:value="filters.task_status"
            clearable
            placeholder="请选择运单状态"
            :options="waybillStatusOptions"
          />
        </QueryField>
        <QueryField v-show="filterExpanded" label="发运申请号">
          <n-input
            v-model:value="filters.apply_no"
            clearable
            placeholder="请输入发运申请号"
            @keyup.enter="handleSearch"
          />
        </QueryField>
        <template #actions>
          <n-button quaternary class="query-card__toggle" @click="filterExpanded = !filterExpanded">
            {{ filterExpanded ? '收起' : '展开' }}
            <span class="query-card__caret" :class="{ 'is-open': filterExpanded }">▾</span>
          </n-button>
          <n-button @click="handleReset">重置</n-button>
          <n-button type="primary" :loading="loading" @click="handleSearch">查询</n-button>
        </template>
      </QueryBar>
    </n-card>

    <!-- 列表 -->
    <n-card class="table-card" :bordered="false">
      <div class="table-toolbar">
        <div class="table-toolbar__actions">
          <n-button v-if="can('esigns:export')" :loading="exporting" @click="handleExport">导出</n-button>
        </div>
      </div>
      <n-data-table
        size="small"
        remote
        :columns="columns"
        :data="rows"
        :loading="loading"
        :pagination="pagination"
        :row-key="rowKey"
        :scroll-x="1782"
        :bordered="false"
      >
        <template #empty>
          <div v-if="loadError" class="esign-error">
            <span>{{ loadError }}</span>
            <n-button size="small" type="primary" quaternary @click="loadPage()">重试</n-button>
          </div>
          <n-empty v-else description="暂无电子签记录" />
        </template>
      </n-data-table>
    </n-card>

    <!-- 详情抽屉 -->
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
              <span v-else class="esign-muted">-</span>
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
        <div v-else class="esign-drawer-skeleton">
          <n-skeleton text width="40%" />
          <n-skeleton text :repeat="6" />
        </div>
      </n-drawer-content>
    </n-drawer>
  </div>
</template>

<style scoped>
/* 签署状态列：CRM 原文文案较长，超宽省略、悬浮可见全文（原生 title） */
.esign-status-cell {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.esign-error {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 16px 0;
  color: #d03050;
  font-size: 14px;
}

:deep(.esign-muted) {
  color: #999999;
}

.esign-drawer-skeleton {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.esign-drawer__alert {
  margin-top: 12px;
}
</style>
