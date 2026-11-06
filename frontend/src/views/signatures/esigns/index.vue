<script setup lang="ts">
/**
 * 电子签台账（契约 5.7 /api/esign-records，snake_case）
 *
 * - 筛选：电子签 ID / 任务单号 / 订单号 / VIN / 发运申请号 / 签署类型 / 委托方 / 客户 / 签署状态
 * - 列表：签 ID/任务单号/申请号/VIN/签署类型/委托方/承运商/客户/
 *         发起时间/签署状态/签署时间/任务状态/操作
 * - 签署状态：签署中、已完成、已撤销、已过期、已拒签。
 * - 详情抽屉：签署信息与关联任务
 */
import { computed, h, onActivated, onMounted, reactive, ref } from 'vue'
import { useMessage, NButton } from 'naive-ui'
import type { DataTableColumns, PaginationProps, SelectOption } from 'naive-ui'
import { exportEsignRecords, listEsignRecords } from '@/services/esigns'
import type { EsignRow } from '@/services/esigns'
import type { EsignQuery, EsignStatus } from '@/types/api'
import { datetime } from '@/utils/format'
import StatusTag from '@/components/StatusTag.vue'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import DetailSection from '@/components/DetailSection.vue'

const message = useMessage()
const filterExpanded = ref(false)

// ---- 筛选 ----
const filters = reactive({
  esign_id: '',
  task_no: '',
  vin: '',
  order_no: '',
  apply_no: '',
  sign_status: null as EsignStatus | null,
  handover: null as 'logistics' | 'customer' | null,
  consignor: '',
  signer_customer: '',
})

const signStatusOptions = computed<SelectOption[]>(() => [
  { label: '签署中', value: 'WAIT_SIGN' },
  { label: '已完成', value: 'SIGNED' },
  { label: '已撤销', value: 'REVOKED' },
  { label: '已过期', value: 'EXPIRED' },
  { label: '已拒签', value: 'REJECTED' },
])

const handoverOptions: SelectOption[] = [
  { label: '物流交接单', value: 'logistics' },
  { label: '客户交接单', value: 'customer' },
]

/** 原型展示：出库后为物流交接单（ES-DW-），到达后为客户交接单（ES-CUST-）。 */
function prototypeKind(row: EsignRow) {
  const party = String(row.sign_party || '')
  const customer = party.includes('客户')
  const suffix = String(row.task_no || row.esign_id || row.id || '').replace(/^FY/, '')
  return {
    id: `${customer ? 'ES-CUST-' : 'ES-DW-'}${suffix}`,
    type: customer ? '客户交接单' : '物流交接单',
  }
}

/** 签署方取 CRM 下发到电子签上的名称。物流交接单没有客户。 */
function signerRoles(row: EsignRow) {
  return {
    consignor: row.party_consignor || '-',
    carrier: row.party_carrier || '-',
    customer: row.party_customer || '-',
  }
}

// ---- 列表（手动分页） ----
const loading = ref(false)
const loadError = ref<string | null>(null)
const rows = ref<EsignRow[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(10)

/** 当前页签署中条数（提示条展示用） */
const waitSignCount = computed(
  () => rows.value.filter((row) => row.sign_status === 'WAIT_SIGN').length,
)

/** 最近一次查询条件（导出复用，保证与列表口径一致） */
const lastQuery = ref<EsignQuery>({})

async function loadPage() {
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
      handover: filters.handover ?? undefined,
      consignor: filters.consignor.trim() || undefined,
      signer_customer: filters.signer_customer.trim() || undefined,
    }
    lastQuery.value = { ...query }
    const result = await listEsignRecords(query)
    rows.value = result?.list ?? []
    total.value = result?.total ?? 0
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error)
    rows.value = []
    total.value = 0
  } finally {
    loading.value = false
  }
  // 抽屉打开时同步最新行数据
  if (selectedId.value !== null) {
    selectedRow.value = rows.value.find((row) => row.id === selectedId.value) ?? selectedRow.value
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
  filters.handover = null
  filters.consignor = ''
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
function rowKey(row: EsignRow): number {
  return row.id ?? 0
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
const selectedId = ref<number | null>(null)
const selectedRow = ref<EsignRow | null>(null)

function openDetail(row: EsignRow) {
  selectedId.value = row.id ?? null
  selectedRow.value = row
  showDrawer.value = true
}

const columns = computed<DataTableColumns<EsignRow>>(() => [
  {
    title: '序号',
    key: '__index',
    width: 60,
    align: 'center',
    fixed: 'left',
    render: (_row, index) => (page.value - 1) * pageSize.value + index + 1,
  },
  {
    title: '电子签 ID',
    key: 'esign_id',
    width: 196,
    resizable: true,
    fixed: 'left',
    ellipsis: { tooltip: true },
    render: (row) => prototypeKind(row).id,
  },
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
  { title: 'VIN', key: 'vin', width: 185, resizable: true, ellipsis: { tooltip: true } },
  {
    title: '签署类型',
    key: 'sign_type',
    width: 132,
    resizable: true,
    render: (row) => prototypeKind(row).type,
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
    width: 180,
    resizable: true,
    ellipsis: { tooltip: true },
    render: (row) => signerRoles(row).carrier,
  },
  {
    title: '客户',
    key: 'signer_customer',
    width: 200,
    resizable: true,
    ellipsis: { tooltip: true },
    render: (row) => signerRoles(row).customer,
  },
  {
    title: '发起时间',
    key: 'initiate_time',
    width: 180,
    resizable: true,
    render: (row) => datetime(row.initiate_time),
  },
  {
    title: '签署状态',
    key: 'sign_status',
    width: 92,
    resizable: true,
    render: (row) => h(StatusTag, { type: 'esign', value: row.sign_status }),
  },
  {
    title: '签署时间',
    key: 'sign_time',
    width: 180,
    resizable: true,
    render: (row) => datetime(row.sign_time),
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

onMounted(loadPage)

// keep-alive 页签切回时刷新列表
onActivated(loadPage)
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
        <QueryField v-show="filterExpanded" label="发运申请号">
          <n-input
            v-model:value="filters.apply_no"
            clearable
            placeholder="请输入发运申请号"
            @keyup.enter="handleSearch"
          />
        </QueryField>
        <QueryField label="签署类型">
          <n-select
            v-model:value="filters.handover"
            clearable
            placeholder="请选择签署类型"
            :options="handoverOptions"
          />
        </QueryField>
        <QueryField label="委托方">
          <n-input
            v-model:value="filters.consignor"
            clearable
            placeholder="请输入委托方"
            @keyup.enter="handleSearch"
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
        <div class="table-summary">
          <span>共 {{ total }} 条记录</span>
          <span>当前页签署中：<b class="esign-summary__wait">{{ waitSignCount }}</b> 条</span>
          <span class="table-toolbar__hint">
            一份运单两份电子签：深向与狮桥、狮桥与客户，各自一份状态。任务取消时关联签署中的电子签置为已撤销
          </span>
        </div>
        <div class="table-toolbar__actions">
          <n-button :loading="exporting" @click="handleExport">导出</n-button>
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
        :scroll-x="2348"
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
    <n-drawer v-model:show="showDrawer" :width="'min(640px, 94vw)'" placement="right">
      <n-drawer-content :title="`电子签详情 · ${selectedRow ? prototypeKind(selectedRow).id : ''}`" closable>
        <div v-if="selectedRow" class="esign-detail">
          <DetailSection title="签署信息" :column="2">
            <n-descriptions-item label="电子签 ID">{{ prototypeKind(selectedRow).id }}</n-descriptions-item>
            <n-descriptions-item label="签署状态">
              <StatusTag type="esign" :value="selectedRow.sign_status" />
            </n-descriptions-item>
            <n-descriptions-item label="VIN" :span="2">{{ selectedRow.vin || '-' }}</n-descriptions-item>
            <n-descriptions-item label="签署类型">{{ prototypeKind(selectedRow).type }}</n-descriptions-item>
            <n-descriptions-item label="委托方">{{ signerRoles(selectedRow).consignor }}</n-descriptions-item>
            <n-descriptions-item label="承运商">{{ signerRoles(selectedRow).carrier }}</n-descriptions-item>
            <n-descriptions-item label="客户">{{ signerRoles(selectedRow).customer }}</n-descriptions-item>
            <n-descriptions-item label="发起时间">{{ datetime(selectedRow.initiate_time) }}</n-descriptions-item>
            <n-descriptions-item label="签署时间">{{ datetime(selectedRow.sign_time) }}</n-descriptions-item>
          </DetailSection>

          <DetailSection title="关联任务" :column="2">
            <n-descriptions-item label="任务单号">{{ selectedRow.task_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="订单号">{{ selectedRow.order_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="发运申请号">{{ selectedRow.apply_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="客户名称">{{ selectedRow.customer_name || '-' }}</n-descriptions-item>
            <n-descriptions-item label="任务状态" :span="2">
              <StatusTag v-if="selectedRow.task_status" type="task" :value="selectedRow.task_status" />
              <span v-else class="esign-muted">-</span>
            </n-descriptions-item>
          </DetailSection>

          <n-alert v-if="selectedRow.sign_status === 'REVOKED' || selectedRow.sign_status === 'CANCELLED'" type="warning" :show-icon="false" class="esign-drawer__alert">
            该电子签已撤销。
          </n-alert>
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
.esign .table-summary {
  flex: 1;
  min-width: 0;
}

.table-summary b {
  color: #2d3033;
  font-variant-numeric: tabular-nums;
}

.table-summary b.esign-summary__wait {
  color: #f0a020;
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

.esign-detail :deep(.detail-section) {
  margin-bottom: 12px;
}

.esign-detail :deep(.detail-section:last-of-type) {
  margin-bottom: 0;
}

.esign-detail :deep(.detail-section__header) {
  margin-bottom: 8px;
}

.esign-detail :deep(.n-descriptions-table-header),
.esign-detail :deep(.n-descriptions-table-content) {
  padding: 6px 10px !important;
}

.esign-drawer__alert {
  margin-top: 12px;
}
</style>
