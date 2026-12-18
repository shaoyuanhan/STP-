<script setup lang="ts">
/**
 * 运输调度 - 发运任务（契约 5.4 / 既有需求 2/3/5/6）
 *
 * - 筛选：任务单号/订单号/发运申请号/VIN/客户名称/任务状态（9 态）/准晚点状态/承运商/计划提车日期/创建日期区间
 * - 列表（以列表1为准，恢复列表2补充字段）：任务单号/任务来源/发运申请号/客户名称/发运地点/交付地区/承运商/司机/任务状态/计划运费（元）/创建时间/计划提车日期/司机提车时间/出库日期/到达时间/完结时间/取消时间/订单号/VIN/预计里程/实际里程/准点情况/延期时间，操作单行
 * - 里程口径：预计里程取起终点坐标计算距离（route_mileage），实际里程取任务起点到实际终点的计算距离（actual_mileage），空值显示「-」
 * - 行多选：仅「待派单」可勾选，选中后顶部「批量派单（N）」
 * - 派单/改派/取消派单携带列表行 version，D0001 冲突时提示并刷新列表
 */
import { computed, h, onActivated, onMounted, reactive, ref, watch } from 'vue'
import type { DataTableColumns, DropdownOption, SelectOption } from 'naive-ui'
import { NButton, NCheckbox, NDropdown, NTag, useDialog } from 'naive-ui'
import { useMessage } from 'naive-ui'
import PageTable from '@/components/PageTable.vue'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import StatusTag from '@/components/StatusTag.vue'
import MoneyText from '@/components/MoneyText.vue'
import TaskDispatchModal from './TaskDispatchModal.vue'
import BatchDispatchModal from './BatchDispatchModal.vue'
import CancelDispatchModal from './CancelDispatchModal.vue'
import TaskDetailDrawer from './TaskDetailDrawer.vue'
import TaskCreateModal from './TaskCreateModal.vue'
import { splitVins } from './shared'
import { can } from '@/services/portal'
import { listAllCarriers } from '@/services/carriers'
import { abnormalEndTask, exportShippingTasks, listShippingTasks, cancelManualTask } from '@/services/tasks'
import { useDictionaryStore } from '@/stores/dictionary'
import { useSessionStore } from '@/stores/session'
import { dateOnly, datetime } from '@/utils/format'
import type { ShippingTaskListItem, ShippingTaskQuery, TaskStatus, TaskType } from '@/types/api'

/** PageTable 实例句柄 */
interface PageTableHandle {
  reload: () => Promise<void>
  refresh: () => Promise<void>
}

const message = useMessage()
const dialog = useDialog()
const dictStore = useDictionaryStore()
const session = useSessionStore()
const lockedTaskType = computed<TaskType | null>(() => (
  session.dataScope === 'TRIAL_ONLY'
    ? 'TRIAL'
    : session.dataScope === 'VALIDATION_ONLY'
      ? 'VALIDATION'
      : null
))
const taskTypeLocked = computed(() => lockedTaskType.value !== null)

let skipCarrierActivation = false

onMounted(() => {
  // 字典预加载（状态下拉/StatusTag 兜底共用，失败不阻塞页面）
  dictStore.ensureLoaded().catch(() => {})
  skipCarrierActivation = true
  loadCarrierOptions()
})

// keep-alive 页签切回时重新拉取承运商下拉（承运商页新增后回来自动可见）
onActivated(() => {
  if (skipCarrierActivation) {
    skipCarrierActivation = false
    return
  }
  loadCarrierOptions()
})

// ---------------- 承运商筛选下拉 ----------------
const carrierOptions = ref<SelectOption[]>([])

async function loadCarrierOptions() {
  try {
    const carriers = await listAllCarriers()
    carrierOptions.value = carriers.map((c) => ({ label: c.carrier_name, value: c.id }))
  } catch {
    carrierOptions.value = []
  }
}

// ---------------- 筛选 ----------------
const filter = reactive({
  task_no: '',
  apply_no: '',
  order_no: '',
  vin: '',
  customer_name: '',
  status: null as TaskStatus | null,
  timeliness: null as 'PUNCTUAL' | 'WITHIN_GRACE' | 'OVER_GRACE' | null,
  carrier_id: null as number | null,
  range: null as [string, string] | null, // 创建日期区间
  planPickupRange: null as [string, string] | null,
  task_source: null as 'CRM' | 'MANUAL' | null,
  task_type: null as TaskType | null,
})

// 筛选区收起/展开：收起时仅显示首行高频字段，已填值不丢失
const filterExpanded = ref(false)

const statusOptions = computed<SelectOption[]>(() =>
  dictStore.taskStatusOptions.map((o) => ({ label: o.label, value: o.value })),
)

const timelinessOptions: SelectOption[] = [
  { label: '准点', value: 'PUNCTUAL' },
  { label: '晚点', value: 'WITHIN_GRACE' },
  { label: '超时', value: 'OVER_GRACE' },
]

/** 已应用的查询（_t 变化强制 PageTable 重新请求） */
type AppliedQuery = {
  task_no?: string
  apply_no?: string
  order_no?: string
  vin?: string
  customer_name?: string
  status?: TaskStatus
  timeliness?: 'PUNCTUAL' | 'WITHIN_GRACE' | 'OVER_GRACE'
  carrier_id?: number
  start_date?: string
  end_date?: string
  plan_pickup_start?: string
  plan_pickup_end?: string
  task_source?: 'CRM' | 'MANUAL'
  task_type?: TaskType
  _t: number
}
const applied = ref<AppliedQuery>({ _t: 0 })

function buildAppliedQuery(): AppliedQuery {
  return {
    task_no: filter.task_no.trim() || undefined,
    apply_no: filter.apply_no.trim() || undefined,
    order_no: filter.order_no.trim() || undefined,
    vin: filter.vin.trim() || undefined,
    customer_name: filter.customer_name.trim() || undefined,
    status: filter.status ?? undefined,
    timeliness: filter.timeliness ?? undefined,
    carrier_id: filter.carrier_id ?? undefined,
    start_date: filter.range?.[0],
    end_date: filter.range?.[1],
    plan_pickup_start: filter.planPickupRange?.[0],
    plan_pickup_end: filter.planPickupRange?.[1],
    task_source: filter.task_source ?? undefined,
    task_type: lockedTaskType.value ?? (filter.task_type ?? undefined),
    _t: Date.now(),
  }
}

function handleSearch() {
  applied.value = buildAppliedQuery()
}

function handleReset() {
  filter.task_no = ''
  filter.apply_no = ''
  filter.order_no = ''
  filter.vin = ''
  filter.customer_name = ''
  filter.status = null
  filter.timeliness = null
  filter.carrier_id = null
  filter.range = null
  filter.planPickupRange = null
  filter.task_source = null
  filter.task_type = lockedTaskType.value
  applied.value = buildAppliedQuery()
}

watch(lockedTaskType, (locked) => {
  if (!locked) return
  filter.task_type = locked
  applied.value = buildAppliedQuery()
}, { immediate: true })

// ---------------- 导出（当前筛选条件下的全量数据） ----------------
const exporting = ref(false)

async function handleExport() {
  if (exporting.value) return
  exporting.value = true
  try {
    const query = { ...applied.value } as Record<string, unknown>
    delete query._t
    const filename = await exportShippingTasks(query as ShippingTaskQuery)
    message.success(`已导出：${filename}`)
  } catch (error) {
    message.error(error instanceof Error ? error.message : '导出失败，请稍后重试')
  } finally {
    exporting.value = false
  }
}

// ---------------- 列表 ----------------
const tableRef = ref<PageTableHandle | null>(null)
const currentRows = ref<ShippingTaskListItem[]>([])
const checkedKeys = ref<number[]>([])

async function fetchTasks({ page, pageSize }: { page: number; pageSize: number }) {
  const q = applied.value
  const result = await listShippingTasks({
    page,
    size: pageSize,
    task_no: q.task_no,
    apply_no: q.apply_no,
    order_no: q.order_no,
    vin: q.vin,
    customer_name: q.customer_name,
    status: q.status,
    timeliness: q.timeliness,
    carrier_id: q.carrier_id,
    start_date: q.start_date,
    end_date: q.end_date,
    plan_pickup_start: q.plan_pickup_start,
    plan_pickup_end: q.plan_pickup_end,
    task_source: q.task_source,
  })
  currentRows.value = result.list ?? []
  // 翻页/筛选后清空勾选（批量派单只作用于当前页快照）
  checkedKeys.value = []
  return { list: currentRows.value, total: result.total ?? 0 }
}

// ---------------- 行多选（仅待派单可勾选） ----------------
const selectableRows = computed(() => currentRows.value.filter((r) => r.status === 'WAIT_DISPATCH'))
const checkedSelectable = computed(() =>
  selectableRows.value.filter((r) => checkedKeys.value.includes(r.id)),
)
const allSelected = computed(
  () => selectableRows.value.length > 0 && selectableRows.value.every((r) => checkedKeys.value.includes(r.id)),
)
const someSelected = computed(() => checkedKeys.value.length > 0 && !allSelected.value)

function toggleRow(id: number, checked: boolean) {
  if (checked) {
    if (!checkedKeys.value.includes(id)) checkedKeys.value = [...checkedKeys.value, id]
  } else {
    checkedKeys.value = checkedKeys.value.filter((k) => k !== id)
  }
}

function toggleAll(checked: boolean) {
  checkedKeys.value = checked ? selectableRows.value.map((r) => r.id) : []
}

// ---------------- 单元格渲染 ----------------
function renderCarrier(row: ShippingTaskListItem) {
  if (!row.carrier_name) return h('span', { class: 'muted' }, '-')
  return h('span', { title: row.carrier_name }, row.carrier_name)
}

function renderDriver(row: ShippingTaskListItem) {
  if (!row.carrier_name) return h('span', { class: 'muted' }, '-')
  if (!row.driver_name) return h('span', { class: 'muted' }, '司机待分配')
  return h('span', { title: row.driver_name }, row.driver_name)
}

/** VIN：一车一单，多车时首个 + 「等 N 台」，悬停可见全号 */
function renderVins(row: ShippingTaskListItem) {
  const list = splitVins(row.vins)
  if (!list.length) return h('span', { class: 'muted' }, '-')
  if (list.length === 1) return h('span', { title: list[0] }, list[0])
  return h('span', { title: list.join('、') }, [
    list[0],
    h('span', { class: 'muted' }, ` 等 ${list.length} 台`),
  ])
}

/** 里程（预计/实际）：单位在表头，单元格只放数值，空值显示「-」 */
function renderMileage(value: ShippingTaskListItem['route_mileage']) {
  if (value === null || value === undefined || value === '') return h('span', { class: 'muted' }, '-')
  return h('span', {}, String(value))
}

/** 延期时间：分钟按「X 天 X 小时 X 分」折算，未延期显示「-」 */
function formatDelay(value: unknown): string {
  if (value === null || value === undefined || value === '') return '-'
  const totalMinutes = Math.round(Number(value))
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return '-'
  const days = Math.floor(totalMinutes / (24 * 60))
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60)
  const minutes = totalMinutes % 60
  const parts: string[] = []
  if (days > 0) parts.push(`${days} 天`)
  if (hours > 0) parts.push(`${hours} 小时`)
  if (minutes > 0 || !parts.length) parts.push(`${minutes} 分`)
  return parts.join(' ')
}

function handleMoreAction(key: string | number, row: ShippingTaskListItem) {
  if (key === 'cancel-dispatch') openCancel(row)
  if (key === 'cancel-task') confirmCancelTask(row)
  if (key === 'edit-task') openEdit(row)
  if (key === 'abnormal-end') openAbnormalEnd(row)
}

// ---------------- 在途异常结束弹窗（路径 1） ----------------
const showAbnormalEndModal = ref(false)
const abnormalEndRow = ref<ShippingTaskListItem | null>(null)
const abnormalEndReason = ref('')
const abnormalEndSubmitting = ref(false)

function openAbnormalEnd(row: ShippingTaskListItem) {
  abnormalEndRow.value = row
  abnormalEndReason.value = ''
  showAbnormalEndModal.value = true
}

async function submitAbnormalEnd() {
  const row = abnormalEndRow.value
  if (!row) return
  const reason = abnormalEndReason.value.trim()
  if (!reason) {
    message.warning('请填写异常结束原因')
    return
  }
  abnormalEndSubmitting.value = true
  try {
    const result = await abnormalEndTask(row.id, { version: row.version, reason })
    message.success(result.message || '已通知承运商异常结束')
    showAbnormalEndModal.value = false
    refreshList()
  } catch (error) {
    message.error(error instanceof Error ? error.message : '操作失败')
  } finally {
    abnormalEndSubmitting.value = false
  }
}

function confirmCancelTask(row: ShippingTaskListItem) {
  dialog.warning({
    title: '取消任务',
    content: `确认取消手工任务 ${row.task_no}？仅待派单可以取消。`,
    positiveText: '取消任务',
    negativeText: '返回',
    onPositiveClick: async () => {
      try {
        const result = await cancelManualTask(row.id, { version: row.version })
        message.success(result.message || '手工任务已取消')
        refreshList()
      } catch (error) {
        message.error(error instanceof Error ? error.message : '取消失败')
      }
    },
  })
}

function renderActions(row: ShippingTaskListItem) {
  const buttons = [
    h(
      NButton,
      { size: 'small', quaternary: true, type: 'primary', onClick: () => openDetail(row) },
      { default: () => '详情' },
    ),
  ]
  if (row.status === 'WAIT_DISPATCH' && can('tasks:dispatch')) {
    buttons.push(
      h(
        NButton,
        { size: 'small', quaternary: true, type: 'primary', onClick: () => openDispatch(row) },
        { default: () => '派单' },
      ),
    )
  }
  if (row.status === 'DISPATCHED' && can('tasks:reassign')) {
    buttons.push(
      h(
        NButton,
        { size: 'small', quaternary: true, type: 'primary', onClick: () => openReassign(row) },
        { default: () => '改派' },
      ),
    )
  }

  const moreOptions: DropdownOption[] = []
  if (['WAIT_DISPATCH', 'DISPATCHED', 'CARRIER_ACCEPTED'].includes(row.status)) {
    if (row.status === 'WAIT_DISPATCH' && row.task_source === 'MANUAL' && can('tasks:manual-edit')) {
      moreOptions.push({ label: '编辑任务', key: 'edit-task' })
    } else if (can('tasks:edit-route')) {
      moreOptions.push({ label: '编辑起终点', key: 'edit-task' })
    }
  } else if (['PICKED', 'OUTBOUND', 'IN_TRANSIT'].includes(row.status) && can('tasks:edit-route')) {
    moreOptions.push({ label: '编辑终点', key: 'edit-task' })
  }
  if (row.status === 'DISPATCHED' && can('tasks:cancel')) {
    moreOptions.push({ label: '取消派单', key: 'cancel-dispatch' })
  }
  if (row.task_source === 'MANUAL' && row.status === 'WAIT_DISPATCH' && can('tasks:manual-cancel')) {
    moreOptions.push({ label: '取消任务', key: 'cancel-task' })
  }
  if (row.status === 'IN_TRANSIT' && can('tasks:cancel')) {
    moreOptions.push({ label: '异常结束', key: 'abnormal-end' })
  }
  if (moreOptions.length) {
    buttons.push(
      h(
        NDropdown,
        {
          trigger: 'click',
          placement: 'bottom-end',
          options: moreOptions,
          onSelect: (key: string | number) => handleMoreAction(key, row),
        },
        {
          default: () => h(
            NButton,
            { size: 'small', quaternary: true, type: 'primary' },
            { default: () => '更多' },
          ),
        },
      ),
    )
  }

  return h('div', { class: 'action-buttons' }, buttons)
}

const columns = computed<DataTableColumns<ShippingTaskListItem>>(() => [
  {
    key: '__selection',
    width: 42,
    align: 'center',
    fixed: 'left',
    title: () =>
      h(
        'span',
        { title: '仅「待派单」状态的任务可勾选批量派单' },
        [
          h(NCheckbox, {
            checked: allSelected.value,
            indeterminate: someSelected.value,
            disabled: selectableRows.value.length === 0,
            'onUpdate:checked': (v: boolean) => toggleAll(v),
          }),
        ],
      ),
    render: (row) =>
      h(NCheckbox, {
        checked: checkedKeys.value.includes(row.id),
        disabled: row.status !== 'WAIT_DISPATCH',
        'onUpdate:checked': (v: boolean) => toggleRow(row.id, v),
      }),
  },
  {
    title: '任务单号',
    key: 'task_no',
    width: 156,
    fixed: 'left',
    render: (row) =>
      h(
        NButton,
        { text: true, type: 'primary', onClick: () => openDetail(row) },
        { default: () => row.task_no },
      ),
  },
  {
    title: '任务来源',
    key: 'task_source',
    width: 96,
    render: (row) =>
      h(
        NTag,
        {
          size: 'small',
          bordered: false,
          type: row.task_source === 'MANUAL' ? 'info' : 'default',
        },
        { default: () => (row.task_source === 'MANUAL' ? '手工创建' : row.task_source === 'VDM' ? 'VDM 下发' : 'CRM 下发') },
      ),
  },
  {
    title: '业务类型',
    key: 'task_type',
    width: 96,
    render: (row) =>
      h(
        NTag,
        {
          size: 'small',
          bordered: false,
          type: row.task_type === 'TRIAL' ? 'warning' : row.task_type === 'VALIDATION' ? 'success' : 'info',
        },
        { default: () => (row.task_type === 'TRIAL' ? '试用车' : row.task_type === 'VALIDATION' ? '验证车' : '整车销售') },
      ),
  },
  {
    title: '发运申请号',
    key: 'apply_no',
    width: 150,
    ellipsis: { tooltip: true },
    render: (row) => row.apply_no || '—',
  },
  {
    title: 'VIN',
    key: 'vins',
    width: 200,
    ellipsis: { tooltip: true },
    render: (row) => renderVins(row),
  },
  {
    title: '客户名称',
    key: 'customer_name',
    width: 150,
    ellipsis: { tooltip: true },
  },
  {
    title: '提车详细地址',
    key: 'pickup_address',
    width: 200,
    render: (row) => h('span', { class: 'cell-wrap' }, row.pickup_address || row.ship_location || '-'),
  },
  {
    title: '交付详细地址',
    key: 'delivery_address',
    width: 200,
    render: (row) => h('span', { class: 'cell-wrap' }, row.delivery_address || '-'),
  },
  {
    title: '承运商',
    key: 'carrier_name',
    width: 150,
    minWidth: 130,
    ellipsis: { tooltip: true },
    render: (row) => renderCarrier(row),
  },
  {
    title: '司机',
    key: 'driver_name',
    width: 100,
    render: (row) => renderDriver(row),
  },
  {
    title: '任务状态',
    key: 'status',
    width: 104,
    render: (row) => h(StatusTag, { type: 'task', value: row.status }),
  },
  {
    title: 'STP测算里程（km）',
    key: 'route_mileage',
    width: 148,
    render: (row) => renderMileage(row.route_mileage),
  },
  {
    title: 'STP计算运费（元）',
    key: 'plan_freight',
    width: 148,
    render: (row) => h(MoneyText, { value: row.plan_freight }),
  },
  {
    title: '创建时间',
    key: 'create_time',
    width: 180,
    render: (row) => datetime(row.create_time),
  },
  {
    title: '司机提车时间',
    key: 'ship_time',
    width: 180,
    render: (row) => (row.ship_time ? datetime(row.ship_time) : '-'),
  },
  {
    title: '到达时间',
    key: 'arrive_time',
    width: 180,
    render: (row) => (row.arrive_time ? datetime(row.arrive_time) : '-'),
  },
  {
    title: '准晚点情况',
    key: 'timeliness',
    width: 100,
    render: (row) => h(StatusTag, { type: 'timeliness', value: row.timeliness }),
  },
  {
    title: '完结时间',
    key: 'finish_time',
    width: 180,
    render: (row) => (row.finish_time ? datetime(row.finish_time) : '-'),
  },
  {
    title: '操作',
    key: 'actions',
    width: 180,
    align: 'center',
    fixed: 'right',
    render: (row) => renderActions(row),
  },
])

/** 横向滚动宽度按列宽合计，避免小于列宽总和时最右列被固定操作列压住 */
const tableScrollX = computed(() =>
  columns.value.reduce((total, col) => total + (Number((col as { width?: number }).width) || 0), 0),
)

// ---------------- 派单 / 改派 / 取消派单 / 详情 ----------------
const showCreate = ref(false)
const editTaskId = ref<number | null>(null)
watch(showCreate, (visible) => {
  if (!visible) editTaskId.value = null
})

function openEdit(row: ShippingTaskListItem) {
  editTaskId.value = row.id
  showCreate.value = true
}

const showDispatchModal = ref(false)
const dispatchMode = ref<'dispatch' | 'reassign'>('dispatch')
const dispatchTaskRow = ref<ShippingTaskListItem | null>(null)

function openDispatch(row: ShippingTaskListItem) {
  dispatchMode.value = 'dispatch'
  dispatchTaskRow.value = row
  showDispatchModal.value = true
}

function openReassign(row: ShippingTaskListItem) {
  dispatchMode.value = 'reassign'
  dispatchTaskRow.value = row
  showDispatchModal.value = true
}

const showCancelModal = ref(false)
const cancelTaskRow = ref<ShippingTaskListItem | null>(null)

function openCancel(row: ShippingTaskListItem) {
  cancelTaskRow.value = row
  showCancelModal.value = true
}

const showBatchModal = ref(false)

function openBatchDispatch() {
  if (!checkedSelectable.value.length) {
    message.warning('请先勾选「待派单」状态的任务')
    return
  }
  showBatchModal.value = true
}

const showDetailDrawer = ref(false)
const detailTaskId = ref<number | null>(null)

function openDetail(row: ShippingTaskListItem) {
  detailTaskId.value = row.id
  showDetailDrawer.value = true
}

/** 派单/取消/改派/批量派单完成或 D0001 冲突后：清空勾选并刷新列表 */
function refreshList() {
  checkedKeys.value = []
  tableRef.value?.refresh()
}
</script>

<template>
  <div class="stp-page">
    <TaskCreateModal v-show="showCreate" v-model:show="showCreate" :edit-task-id="editTaskId" @success="refreshList" />
    <div v-show="!showCreate">
    <!-- 筛选栏 -->
    <n-card class="query-card" :bordered="false">
      <QueryBar>
        <QueryField label="任务单号">
          <n-input v-model:value="filter.task_no" clearable placeholder="请输入任务单号" @keydown.enter="handleSearch" />
        </QueryField>
        <QueryField label="订单号">
          <n-input v-model:value="filter.order_no" clearable placeholder="请输入订单号" @keydown.enter="handleSearch" />
        </QueryField>
        <QueryField label="VIN">
          <n-input v-model:value="filter.vin" clearable placeholder="请输入 VIN" @keydown.enter="handleSearch" />
        </QueryField>
        <QueryField label="客户名称">
          <n-input v-model:value="filter.customer_name" clearable placeholder="请输入客户名称" @keydown.enter="handleSearch" />
        </QueryField>
        <QueryField label="任务状态">
          <n-select
            v-model:value="filter.status"
            clearable
            :options="statusOptions"
            placeholder="请选择任务状态"
          />
        </QueryField>
        <QueryField label="任务来源">
          <n-select
            v-model:value="filter.task_source"
            clearable
            :options="[
              { label: 'CRM 下发', value: 'CRM' },
              { label: '手工创建', value: 'MANUAL' },
              { label: 'VDM 下发', value: 'VDM' },
            ]"
            placeholder="全部"
          />
        </QueryField>
        <QueryField label="业务类型">
          <n-select
            v-model:value="filter.task_type"
            :clearable="!taskTypeLocked"
            :disabled="taskTypeLocked"
            :options="[
              { label: '整车销售', value: 'DELIVERY' },
              { label: '试用车', value: 'TRIAL' },
              { label: '验证车', value: 'VALIDATION' },
            ]"
            placeholder="全部"
          />
        </QueryField>
        <QueryField label="准晚点状态">
          <n-select
            v-model:value="filter.timeliness"
            clearable
            :options="timelinessOptions"
            placeholder="请选择准晚点状态"
          />
        </QueryField>
        <QueryField v-show="filterExpanded" label="发运申请号">
          <n-input v-model:value="filter.apply_no" clearable placeholder="请输入发运申请号" @keydown.enter="handleSearch" />
        </QueryField>
        <QueryField v-show="filterExpanded" label="承运商">
          <n-select
            v-model:value="filter.carrier_id"
            clearable
            filterable
            :options="carrierOptions"
            placeholder="请选择承运商"
          />
        </QueryField>
        <QueryField v-show="filterExpanded" label="计划提车日期" wide>
          <n-date-picker
            v-model:formatted-value="filter.planPickupRange"
            type="daterange"
            value-format="yyyy-MM-dd"
            clearable
          />
        </QueryField>
        <QueryField v-show="filterExpanded" label="创建日期" wide>
          <n-date-picker
            v-model:formatted-value="filter.range"
            type="daterange"
            value-format="yyyy-MM-dd"
            clearable
          />
        </QueryField>
        <template #actions>
          <n-button @click="handleReset">重置</n-button>
          <n-button type="primary" @click="handleSearch">查询</n-button>
          <n-button
            class="query-card__toggle"
            type="primary"
            ghost
            :aria-expanded="filterExpanded"
            :aria-label="filterExpanded ? '收起筛选条件' : '展开筛选条件'"
            @click="filterExpanded = !filterExpanded"
          >
            <span>{{ filterExpanded ? '收起' : '展开' }}</span>
            <svg class="query-card__toggle-icon" viewBox="0 0 16 16" aria-hidden="true">
              <path
                :d="filterExpanded ? 'M3.5 10.5 8 6l4.5 4.5' : 'M3.5 5.5 8 10l4.5-4.5'"
                fill="none"
                stroke="currentColor"
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="1.5"
              />
            </svg>
          </n-button>
        </template>
      </QueryBar>
    </n-card>

    <!-- 列表 -->
    <n-card class="table-card" :bordered="false">
      <div class="table-toolbar">
        <n-button v-if="can('tasks:create')" type="primary" @click="showCreate = true">新建发运任务</n-button>
        <n-button
          v-if="can('tasks:dispatch')"
          type="primary"
          :disabled="checkedSelectable.length === 0"
          @click="openBatchDispatch"
        >
          {{ checkedSelectable.length ? `批量派单（${checkedSelectable.length}）` : '批量派单' }}
        </n-button>
        <n-button v-if="can('tasks:export')" :loading="exporting" @click="handleExport">导出</n-button>
      </div>
      <PageTable
        ref="tableRef"
        :columns="columns"
        :remote="fetchTasks"
        :query="applied"
        :scroll-x="tableScrollX"
      />
    </n-card>

    </div>

    <!-- 派单 / 改派弹窗 -->
    <TaskDispatchModal
      v-model:show="showDispatchModal"
      :mode="dispatchMode"
      :task="dispatchTaskRow"
      @success="refreshList"
      @conflict="refreshList"
    />

    <!-- 批量派单弹窗 -->
    <BatchDispatchModal
      v-model:show="showBatchModal"
      :tasks="checkedSelectable"
      @success="refreshList"
    />

    <!-- 取消派单弹窗 -->
    <CancelDispatchModal
      v-model:show="showCancelModal"
      :task="cancelTaskRow"
      @success="refreshList"
      @conflict="refreshList"
    />

    <!-- 在途异常结束弹窗 -->
    <n-modal
      v-model:show="showAbnormalEndModal"
      preset="card"
      title="异常结束"
      :style="{ width: '480px' }"
      :mask-closable="false"
    >
      <n-form label-placement="left" :label-width="96" require-mark-placement="left">
        <n-form-item label="任务单号">
          <span>{{ abnormalEndRow?.task_no || '-' }}</span>
        </n-form-item>
        <n-form-item label="异常结束原因" required>
          <n-input
            v-model:value="abnormalEndReason"
            type="textarea"
            :rows="3"
            maxlength="500"
            show-count
            placeholder="请输入异常结束原因"
          />
        </n-form-item>
      </n-form>
      <div class="abnormal-end-risk">终止后不可恢复，将通知承运商回传实际产生运费。</div>
      <template #footer>
        <div class="abnormal-end-footer">
          <n-button @click="showAbnormalEndModal = false">取消</n-button>
          <n-button type="error" :loading="abnormalEndSubmitting" @click="submitAbnormalEnd">确认异常结束</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 任务详情抽屉 -->
    <TaskDetailDrawer v-model:show="showDetailDrawer" :task-id="detailTaskId" />
  </div>
</template>

<style scoped>
.query-card__toggle-icon {
  width: 14px;
  height: 14px;
  margin-left: 6px;
  vertical-align: -2px;
}

:deep(.muted) {
  color: #999999;
}

/* 交付地址完整展示（换行） */
:deep(.cell-wrap) {
  display: block;
  white-space: normal;
  word-break: break-all;
  line-height: 1.5;
}

.abnormal-end-risk {
  margin-left: 96px;
  color: #d03050;
  font-size: 12px;
  line-height: 1.5;
}

.abnormal-end-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
</style>
