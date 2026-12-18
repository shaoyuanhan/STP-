<script setup lang="ts">
/**
 * 结算管理 · 应付运费对账（契约 5.6 /api/freight-bills，snake_case）
 *
 * - 筛选：运费单号 / 任务单号 / 订单号 / 发运申请单号 / VIN / 承运商 / 任务状态 / 对账状态 / 创建时间
 * - 列表：序号/运费单号(YF)/任务单号/订单号/客户/承运商/起始地/讫地/CRM 计划里程/实际里程/
 *         计划运费/实际运费/异常费用/异常描述/
 *         对账状态/对账时间/到达时间(运费单于任务到达时生成，取生成时间)/完结时间/操作
 * - 详情抽屉：运费信息 + 费用调整记录列表（操作时间 / 调整前后金额 / 原因 / 操作人）
 * - 修改运费：仅「待对账」可改，修改待核金额并写调整记录，不提前生成结算实际运费
 * - 确认对账：0→1（reconciler=系统管理员），按待核金额或费用优先级写入结算实际运费
 *
 * 说明：结算实际运费仅在确认对账后生成，异常费用不参与任何金额计算。
 */
import { computed, h, onActivated, onMounted, reactive, ref } from 'vue'
import { useMessage, NButton, NDropdown, NEllipsis } from 'naive-ui'
import type { DataTableColumns, DropdownOption, FormInst, FormItemRule, PaginationProps, SelectOption } from 'naive-ui'
import {
  listFreightBillRows,
  exportFreightBills,
  getFreightBillDetail,
  adjustFreightBill,
  reconcileFreightBill,
} from '@/services/freight'
import type { FreightBillRow } from '@/services/freight'
import { listAllCarriers } from '@/services/carriers'
import { can } from '@/services/portal'
import type {
  FreightBillDetail,
  FreightBillQuery,
  FreightAdjustLog,
  ReconcileStatus,
  TaskStatus,
} from '@/types/api'
import { money, datetime } from '@/utils/format'
import { useDictionaryStore } from '@/stores/dictionary'
import StatusTag from '@/components/StatusTag.vue'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import DetailSection from '@/components/DetailSection.vue'
import ConfirmAction from '@/components/ConfirmAction.vue'
import MoneyText from '@/components/MoneyText.vue'

const message = useMessage()
const dictStore = useDictionaryStore()
const filterExpanded = ref(false)

// ---- 筛选 ----
const filters = reactive({
  freight_no: '',
  task_no: '',
  order_no: '',
  apply_no: '',
  vin: '',
  carrier_id: null as number | null,
  task_status: null as TaskStatus | null,
  reconcile_status: null as ReconcileStatus | null,
  create_range: null as [string, string] | null,
})

const carrierOptions = ref<SelectOption[]>([])
const taskStatusOptions = computed<SelectOption[]>(() =>
  dictStore.taskStatusOptions.map((option) => ({ label: option.label, value: option.value })),
)
const reconcileOptions = computed<SelectOption[]>(() => [
  { label: '待对账', value: 0 },
  { label: '已对账', value: 1 },
])

async function loadCarrierOptions() {
  try {
    const carriers = await listAllCarriers()
    carrierOptions.value = carriers.map((carrier) => ({
      label: carrier.carrier_name,
      value: carrier.id,
    }))
  } catch {
    carrierOptions.value = []
  }
}

// ---- 列表（手动分页） ----
const loading = ref(false)
const loadError = ref<string | null>(null)
const rows = ref<FreightBillRow[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)

/** 最近一次查询条件（导出复用，保证与列表口径一致） */
const lastQuery = ref<FreightBillQuery>({})

let loadSeq = 0

async function loadPage() {
  const seq = ++loadSeq
  loading.value = true
  loadError.value = null
  try {
    const query: FreightBillQuery = {
      page: page.value,
      size: pageSize.value,
      freight_no: filters.freight_no.trim() || undefined,
      task_no: filters.task_no.trim() || undefined,
      order_no: filters.order_no.trim() || undefined,
      apply_no: filters.apply_no.trim() || undefined,
      vin: filters.vin.trim() || undefined,
      carrier_id: filters.carrier_id ?? undefined,
      task_status: filters.task_status ?? undefined,
      reconcile_status: filters.reconcile_status ?? undefined,
      start_time: filters.create_range?.[0],
      end_time: filters.create_range?.[1],
    }
    lastQuery.value = { ...query }
    const result = await listFreightBillRows(query)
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
}

function handleSearch() {
  page.value = 1
  loadPage()
}

function handleReset() {
  filters.freight_no = ''
  filters.task_no = ''
  filters.order_no = ''
  filters.apply_no = ''
  filters.vin = ''
  filters.carrier_id = null
  filters.task_status = null
  filters.reconcile_status = null
  filters.create_range = null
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
    const filename = await exportFreightBills(lastQuery.value)
    message.success(`已导出：${filename}`)
  } catch (error) {
    message.error(error instanceof Error ? error.message : '导出失败，请稍后重试')
  } finally {
    exporting.value = false
  }
}

/** 行 key */
function rowKey(row: FreightBillRow): number {
  return row.id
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

/** 待对账：可改运费 / 可对账 */
function isPending(bill: { reconcile_status: number }): boolean {
  return Number(bill.reconcile_status) === 0
}

function pendingSettlementFreight(bill: FreightBillRow | null) {
  return Number(
    bill?.pending_freight
    ?? bill?.carrier_reported_freight
    ?? bill?.actual_calc_freight
    ?? bill?.stp_plan_freight
    ?? bill?.plan_freight
    ?? bill?.upstream_plan_freight
    ?? 0,
  )
}

// ---- 操作按钮（列表行内） ----
function openDetail(bill: FreightBillRow) {
  drawerId.value = bill.id
  showDrawer.value = true
  loadDetail(bill.id)
}

function openAdjust(bill: FreightBillRow) {
  adjustTarget.value = bill
  adjustForm.amount = null
  adjustForm.reason = ''
  showAdjustModal.value = true
  adjustFormRef.value?.restoreValidation()
}

function askReconcile(bill: FreightBillRow) {
  // 已对账拦截（列表数据滞后或并发操作时兜底，正常情况下按钮不展示）
  if (!isPending(bill)) {
    message.warning('该运费单已对账，无需重复操作')
    return
  }
  reconcileTarget.value = bill
  showReconcileConfirm.value = true
}

const columns = computed<DataTableColumns<FreightBillRow>>(() => [
  {
    title: '序号',
    key: '__index',
    width: 60,
    align: 'center',
    fixed: 'left',
    render: (_row, index) => (page.value - 1) * pageSize.value + index + 1,
  },
  {
    title: '运费单号',
    key: 'freight_no',
    width: 150,
    resizable: true,
    fixed: 'left',
    ellipsis: { tooltip: true },
  },
  { title: '任务单号', key: 'task_no', width: 150, resizable: true, ellipsis: { tooltip: true } },
  {
    title: '订单号',
    key: 'order_no',
    width: 150,
    resizable: true,
    ellipsis: { tooltip: true },
    render: (row) => row.order_no || '-',
  },
  {
    title: '客户',
    key: 'customer_name',
    width: 140,
    minWidth: 130,
    resizable: true,
    ellipsis: { tooltip: true },
  },
  {
    title: '承运商',
    key: 'carrier_name',
    width: 140,
    resizable: true,
    ellipsis: { tooltip: true },
    render: (row) => row.carrier_name || '-',
  },
  {
    title: '起始地',
    key: 'start_location',
    width: 180,
    resizable: true,
    ellipsis: { tooltip: true },
    render: (row) => row.start_location || '-',
  },
  {
    title: '讫地',
    key: 'end_location',
    width: 180,
    resizable: true,
    ellipsis: { tooltip: true },
    render: (row) => row.end_location || '-',
  },
  {
    title: '上游计划里程（km）',
    key: 'mileage',
    width: 156,
    resizable: true,
    render: (row) =>
      row.mileage !== null && row.mileage !== undefined && row.mileage !== ''
        ? String(row.mileage)
        : '-',
  },
  {
    title: '系统里程（km）',
    key: 'stp_plan_mileage',
    width: 152,
    resizable: true,
    render: (row) =>
      row.stp_plan_mileage !== null && row.stp_plan_mileage !== undefined && row.stp_plan_mileage !== ''
        ? String(row.stp_plan_mileage)
        : '-',
  },
  {
    title: '实测里程（km）',
    key: 'actual_mileage',
    width: 132,
    resizable: true,
    render: (row) =>
      row.actual_mileage !== null && row.actual_mileage !== undefined && row.actual_mileage !== ''
        ? String(row.actual_mileage)
        : '—（待补算）',
  },
  {
    title: '承运商申报里程（km）',
    key: 'carrier_reported_mileage',
    width: 168,
    resizable: true,
    render: (row) =>
      row.carrier_reported_mileage !== null && row.carrier_reported_mileage !== undefined && row.carrier_reported_mileage !== ''
        ? String(row.carrier_reported_mileage)
        : '-',
  },
  {
    title: '上游计划运费（元）',
    key: 'upstream_plan_freight',
    width: 156,
    resizable: true,
    render: (row) => h(MoneyText, { value: row.upstream_plan_freight }),
  },
  {
    title: '系统运费（元）',
    key: 'stp_plan_freight',
    width: 152,
    resizable: true,
    render: (row) => h(MoneyText, { value: row.stp_plan_freight ?? row.plan_freight }),
  },
  {
    title: '实测运费（元）',
    key: 'actual_calc_freight',
    width: 140,
    resizable: true,
    render: (row) => h(MoneyText, { value: row.actual_calc_freight }),
  },
  {
    title: '承运商申报运费（元）',
    key: 'carrier_reported_freight',
    width: 168,
    resizable: true,
    render: (row) => h(MoneyText, { value: row.carrier_reported_freight }),
  },
  {
    title: '待核运费（元）',
    key: 'pending_freight',
    width: 144,
    resizable: true,
    render: (row) => h(MoneyText, { value: pendingSettlementFreight(row) }),
  },
  {
    title: '结算运费（元）',
    key: 'actual_freight',
    width: 140,
    resizable: true,
    render: (row) => h(MoneyText, { value: row.actual_freight }),
  },
  {
    title: '异常费用（元）',
    key: 'exception_fee',
    width: 124,
    resizable: true,
    render: (row) => {
      const fee = Number(row.exception_fee || 0)
      return fee ? h(MoneyText, { value: fee }) : '-'
    },
  },
  {
    title: '异常描述',
    key: 'exception_desc',
    width: 200,
    resizable: true,
    render: (row) => {
      const desc = String(row.exception_desc || '').trim()
      if (!desc) return '-'
      return h(
        NEllipsis,
        { style: 'max-width: 184px', lineClamp: 1 },
        { default: () => desc, tooltip: () => desc },
      )
    },
  },
  {
    title: '对账状态',
    key: 'reconcile_status',
    width: 92,
    resizable: true,
    render: (row) => h(StatusTag, { type: 'reconcile', value: row.reconcile_status }),
  },
  {
    title: '对账时间',
    key: 'reconcile_time',
    width: 180,
    resizable: true,
    render: (row) => datetime(row.reconcile_time),
  },
  {
    title: '到达时间',
    key: 'create_time',
    width: 180,
    resizable: true,
    render: (row) => datetime(row.create_time),
  },
  {
    title: '完结时间',
    key: 'finish_time',
    width: 180,
    resizable: true,
    render: (row) => datetime(row.finish_time),
  },
  {
    title: '操作',
    key: 'actions',
    width: 180,
    align: 'center',
    resizable: true,
    fixed: 'right',
    render: (row) => {
      const buttons = [
        h(
          NButton,
          { size: 'small', quaternary: true, type: 'primary', onClick: () => openDetail(row) },
          { default: () => '费用明细' },
        ),
      ]
      if (isPending(row)) {
        if (can('freight:adjust')) {
          buttons.push(
            h(
              NButton,
              { size: 'small', quaternary: true, type: 'primary', onClick: () => openAdjust(row) },
              { default: () => '修改运费' },
            ),
          )
        }
        if (can('freight:reconcile')) {
          const moreOptions: DropdownOption[] = [{ label: '确认对账', key: 'reconcile' }]
          buttons.push(
            h(
              NDropdown,
              {
                trigger: 'click',
                placement: 'bottom-end',
                options: moreOptions,
                onSelect: () => askReconcile(row),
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
      }
      return h('div', { class: 'action-buttons' }, buttons)
    },
  },
])

// ---- 详情抽屉 ----
const showDrawer = ref(false)
const drawerId = ref<number | null>(null)
const drawerDetail = ref<FreightBillDetail | null>(null)
const drawerLoading = ref(false)
const drawerError = ref<string | null>(null)

async function loadDetail(id: number) {
  drawerLoading.value = true
  drawerError.value = null
  drawerDetail.value = null
  try {
    drawerDetail.value = await getFreightBillDetail(id)
  } catch (error) {
    drawerError.value = error instanceof Error ? error.message : String(error)
  } finally {
    drawerLoading.value = false
  }
}

const drawerBill = computed<FreightBillRow | null>(() => {
  const detail = drawerDetail.value
  return detail ? (detail.bill as FreightBillRow) : null
})

const adjustLogs = computed<FreightAdjustLog[]>(() =>
  [...(drawerDetail.value?.adjustLogs ?? [])].sort(
    (a, b) => new Date(b.create_time ?? 0).getTime() - new Date(a.create_time ?? 0).getTime(),
  ),
)

/** 费用调整记录列表列定义（按时间倒序展示，最近一次在最上） */
const adjustColumns = computed<DataTableColumns<FreightAdjustLog>>(() => [
  {
    title: '操作时间',
    key: 'create_time',
    width: 180,
    render: (row) => datetime(row.create_time),
  },
  {
    title: '调整前运费（元）',
    key: 'before_freight',
    width: 120,
    align: 'right',
    render: (row) => money(row.before_freight),
  },
  {
    title: '调整后运费（元）',
    key: 'after_freight',
    width: 120,
    align: 'right',
    render: (row) => h('span', { class: 'freight-adjust-cell' }, money(row.after_freight)),
  },
  {
    title: '调整原因',
    key: 'adjust_reason',
    minWidth: 160,
    ellipsis: { tooltip: true },
  },
  {
    title: '操作人',
    key: 'operator',
    width: 88,
    render: (row) => row.operator || '-',
  },
])

function adjustRowKey(row: FreightAdjustLog): number | string {
  return row.id ?? `${row.create_time ?? ''}-${row.after_freight}`
}

/** 抽屉内对已对账单据的拦截提示 */
function drawerAdjust() {
  const bill = drawerBill.value
  if (!bill) return
  if (!isPending(bill)) {
    message.warning('该运费单已对账，运费不可修改')
    return
  }
  openAdjust(bill)
}

function drawerReconcile() {
  const bill = drawerBill.value
  if (!bill) return
  if (!isPending(bill)) {
    message.warning('该运费单已对账，无需重复操作')
    return
  }
  askReconcile(bill)
}

// ---- 修改运费弹窗（仅待对账可改） ----
const showAdjustModal = ref(false)
const adjustSubmitting = ref(false)
const adjustFormRef = ref<FormInst | null>(null)
const adjustTarget = ref<FreightBillRow | null>(null)
const adjustFreightText = computed(() => {
  if (!adjustTarget.value) return '—'
  return money(pendingSettlementFreight(adjustTarget.value))
})
const adjustSourceBadge = computed<{ label: string; type: 'info' | 'warning' | 'default' }>(() => {
  const bill = adjustTarget.value
  if (!bill) return { label: '—', type: 'default' }
  if (bill.pending_freight != null) {
    if (bill.carrier_reported_freight != null && Number(bill.pending_freight) === Number(bill.carrier_reported_freight)) {
      return { label: '承运商上报', type: 'info' }
    }
    return { label: '人工调价后', type: 'warning' }
  }
  if (bill.carrier_reported_freight != null) return { label: '承运商上报', type: 'info' }
  if (bill.actual_calc_freight != null) return { label: '系统计算', type: 'default' }
  return { label: '计划运费', type: 'default' }
})
const adjustCalcFreightText = computed(() => {
  const bill = adjustTarget.value
  if (!bill) return '—'
  const val = bill.actual_calc_freight ?? bill.stp_plan_freight ?? bill.plan_freight
  return val != null ? money(val) : '—'
})
const adjustCalcSubLabel = computed(() => {
  return adjustTarget.value?.actual_calc_freight != null ? '按实测里程计算' : '按系统里程计算'
})
const adjustHasExceptionFee = computed(() => {
  const fee = adjustTarget.value?.exception_fee
  return fee != null && Number(fee) > 0
})
const adjustExceptionFeeText = computed(() => {
  return adjustHasExceptionFee.value ? money(adjustTarget.value?.exception_fee) : '—'
})
const adjustExceptionDescText = computed(() => {
  return adjustTarget.value?.exception_desc?.trim() || '无异常说明'
})
const adjustForm = reactive({
  amount: null as number | null,
  reason: '',
})

const adjustRules: Record<string, FormItemRule | FormItemRule[]> = {
  amount: {
    trigger: ['blur', 'change'],
    validator: (_rule, value: number | null) => {
      if (value === null || value === undefined) return new Error('请输入修改后运费')
      if (!Number.isFinite(value) || value <= 0) return new Error('修改后运费须为大于 0 的金额')
      if (adjustTarget.value && value === pendingSettlementFreight(adjustTarget.value)) {
        return new Error('修改后运费与当前待核运费一致，无需修改')
      }
      return true
    },
  },
  reason: {
    trigger: ['input', 'blur'],
    validator: (_rule, value: string) => {
      if (!value || !value.trim()) return new Error('请填写调整原因')
      if (value.trim().length > 255) return new Error('调整原因不能超过 255 字')
      return true
    },
  },
}

async function submitAdjust() {
  const target = adjustTarget.value
  if (!target) return
  try {
    await adjustFormRef.value?.validate()
  } catch {
    return
  }
  adjustSubmitting.value = true
  try {
    const result = (await adjustFreightBill(target.id, {
      actual_freight: adjustForm.amount as number,
      reason: adjustForm.reason.trim(),
    })) as unknown as { message?: string }
    message.success(result?.message || '运费修改成功，已记录调整日志')
    showAdjustModal.value = false
    if (drawerId.value === target.id) await loadDetail(target.id)
    await loadPage()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    adjustSubmitting.value = false
  }
}

// ---- 确认对账 ----
const showReconcileConfirm = ref(false)
const reconcileTarget = ref<FreightBillRow | null>(null)
const reconcileSubmitting = ref(false)

async function submitReconcile() {
  const target = reconcileTarget.value
  if (!target) return
  reconcileSubmitting.value = true
  try {
    // 成功文案以后端 message 为准（"确认对账成功"）
    const env = await reconcileFreightBill(target.id)
    message.success(env.message || '确认对账成功')
    showReconcileConfirm.value = false
    if (drawerId.value === target.id) await loadDetail(target.id)
    await loadPage()
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error))
  } finally {
    reconcileSubmitting.value = false
  }
}

let skipFirstActivation = false

onMounted(() => {
  skipFirstActivation = true
  dictStore.ensureLoaded().catch(() => {})
  loadCarrierOptions()
  loadPage()
})

// keep-alive 首次插入会同时走 onMounted。切回页签时再刷新承运商下拉与列表。
onActivated(() => {
  if (skipFirstActivation) {
    skipFirstActivation = false
    return
  }
  loadCarrierOptions()
  loadPage()
})
</script>

<template>
  <div class="stp-page freight">
    <!-- 筛选 -->
    <n-card class="query-card" :bordered="false">
      <QueryBar>
        <QueryField label="运费单号">
          <n-input
            v-model:value="filters.freight_no"
            clearable
            placeholder="请输入运费单号（YF 开头）"
            @keyup.enter="handleSearch"
          />
        </QueryField>
        <QueryField label="任务单号">
          <n-input
            v-model:value="filters.task_no"
            clearable
            placeholder="请输入任务单号"
            @keyup.enter="handleSearch"
          />
        </QueryField>
        <QueryField label="承运商">
          <n-select
            v-model:value="filters.carrier_id"
            clearable
            filterable
            placeholder="请选择承运商"
            :options="carrierOptions"
          />
        </QueryField>
        <QueryField label="任务状态">
          <n-select
            v-model:value="filters.task_status"
            clearable
            placeholder="请选择任务状态"
            :options="taskStatusOptions"
          />
        </QueryField>
        <QueryField label="对账状态">
          <n-select
            v-model:value="filters.reconcile_status"
            clearable
            placeholder="请选择对账状态"
            :options="reconcileOptions"
          />
        </QueryField>
        <QueryField v-show="filterExpanded" label="订单号">
          <n-input
            v-model:value="filters.order_no"
            clearable
            placeholder="请输入订单号"
            @keyup.enter="handleSearch"
          />
        </QueryField>
        <QueryField v-show="filterExpanded" label="发运申请单号">
          <n-input
            v-model:value="filters.apply_no"
            clearable
            placeholder="请输入发运申请单号"
            @keyup.enter="handleSearch"
          />
        </QueryField>
        <QueryField v-show="filterExpanded" label="VIN">
          <n-input
            v-model:value="filters.vin"
            clearable
            placeholder="请输入 VIN"
            @keyup.enter="handleSearch"
          />
        </QueryField>
        <QueryField v-show="filterExpanded" label="创建时间">
          <n-date-picker
            v-model:formatted-value="filters.create_range"
            type="daterange"
            value-format="yyyy-MM-dd"
            clearable
          />
        </QueryField>
        <template #actions>
          <n-button @click="handleReset">重置</n-button>
          <n-button type="primary" :loading="loading" @click="handleSearch">查询</n-button>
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
        <div class="table-toolbar__actions">
          <n-button v-if="can('freight:export')" :loading="exporting" @click="handleExport">导出</n-button>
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
        :scroll-x="3664"
        :bordered="false"
      >
        <template #empty>
          <div v-if="loadError" class="freight-error">
            <span>{{ loadError }}</span>
            <n-button size="small" type="primary" quaternary @click="loadPage()">重试</n-button>
          </div>
          <n-empty v-else description="暂无运费单，任务到达后自动生成" />
        </template>
      </n-data-table>
    </n-card>

    <!-- 详情抽屉 -->
    <n-drawer v-model:show="showDrawer" :width="'min(860px, 94vw)'" placement="right">
      <n-drawer-content title="费用明细" closable>
        <n-spin :show="drawerLoading">
          <div v-if="drawerError" class="freight-error freight-error--drawer">
            <span>{{ drawerError }}</span>
            <n-button size="tiny" type="primary" @click="drawerId !== null && loadDetail(drawerId)">
              重试
            </n-button>
          </div>
          <template v-else-if="drawerBill">
            <DetailSection title="运费信息" :column="2">
              <n-descriptions-item label="运费单号">{{ drawerBill.freight_no }}</n-descriptions-item>
              <n-descriptions-item label="任务单号">{{ drawerBill.task_no }}</n-descriptions-item>
              <n-descriptions-item label="订单号">{{ drawerBill.order_no || '-' }}</n-descriptions-item>
              <n-descriptions-item label="发运申请号">{{ drawerBill.apply_no || '-' }}</n-descriptions-item>
              <n-descriptions-item label="客户名称">{{ drawerBill.customer_name || '-' }}</n-descriptions-item>
              <n-descriptions-item label="承运商">
                {{ drawerBill.carrier_name || '-' }}
                <span v-if="drawerBill.carrier_code" class="freight-muted">（{{ drawerBill.carrier_code }}）</span>
              </n-descriptions-item>
              <n-descriptions-item label="司机">{{ drawerBill.driver_name || '-' }}</n-descriptions-item>
              <n-descriptions-item label="起始地" :span="2">{{ drawerBill.start_location || '-' }}</n-descriptions-item>
              <n-descriptions-item label="讫地" :span="2">{{ drawerBill.end_location || '-' }}</n-descriptions-item>
              <n-descriptions-item label="上游计划里程（km）">
                {{ drawerBill.mileage === null || drawerBill.mileage === undefined || drawerBill.mileage === '' ? '-' : drawerBill.mileage }}
              </n-descriptions-item>
              <n-descriptions-item label="上游计划运费（元）">{{ money(drawerBill.upstream_plan_freight) }}</n-descriptions-item>
              <n-descriptions-item label="系统里程（km）">
                {{ drawerBill.stp_plan_mileage === null || drawerBill.stp_plan_mileage === undefined || drawerBill.stp_plan_mileage === '' ? '-' : drawerBill.stp_plan_mileage }}
              </n-descriptions-item>
              <n-descriptions-item label="系统运费（元）">{{ money(drawerBill.stp_plan_freight ?? drawerBill.plan_freight) }}</n-descriptions-item>
              <n-descriptions-item label="实测里程（km）">
                {{ drawerBill.actual_mileage === null || drawerBill.actual_mileage === undefined || drawerBill.actual_mileage === '' ? '—（待补算）' : drawerBill.actual_mileage }}
              </n-descriptions-item>
              <n-descriptions-item label="实测运费（元）">{{ money(drawerBill.actual_calc_freight) }}</n-descriptions-item>
              <n-descriptions-item label="承运商申报里程（km）">
                {{ drawerBill.carrier_reported_mileage === null || drawerBill.carrier_reported_mileage === undefined || drawerBill.carrier_reported_mileage === '' ? '-' : drawerBill.carrier_reported_mileage }}
              </n-descriptions-item>
              <n-descriptions-item label="承运商申报运费（元）">{{ money(drawerBill.carrier_reported_freight) }}</n-descriptions-item>
              <n-descriptions-item label="待核运费（元）">{{ money(pendingSettlementFreight(drawerBill)) }}</n-descriptions-item>
              <n-descriptions-item label="结算运费（元）">{{ money(drawerBill.actual_freight) }}</n-descriptions-item>
              <n-descriptions-item label="实际终点" :span="2">{{ drawerBill.actual_end_address || '-' }}</n-descriptions-item>
              <n-descriptions-item label="异常费用（元）">{{ Number(drawerBill.exception_fee ?? 0) > 0 ? money(drawerBill.exception_fee) : '-' }}</n-descriptions-item>
              <n-descriptions-item label="异常描述" :span="2">{{ drawerBill.exception_desc || '-' }}</n-descriptions-item>
              <n-descriptions-item label="任务状态">
                <StatusTag type="task" :value="drawerBill.task_status ?? null" />
              </n-descriptions-item>
              <n-descriptions-item label="对账状态">
                <StatusTag type="reconcile" :value="drawerBill.reconcile_status" />
              </n-descriptions-item>
              <n-descriptions-item label="到达时间">
                {{ datetime(drawerBill.create_time) }}
                <span class="freight-muted">（到达时生成）</span>
              </n-descriptions-item>
              <n-descriptions-item label="完结时间">{{ datetime(drawerBill.finish_time) }}</n-descriptions-item>
              <n-descriptions-item label="对账时间">{{ datetime(drawerBill.reconcile_time) }}</n-descriptions-item>
              <n-descriptions-item label="对账人">{{ drawerBill.reconciler || '-' }}</n-descriptions-item>
            </DetailSection>

            <div class="freight-section">
              <div class="freight-section__header">
                <span class="stp-section-title">费用调整记录</span>
                <span class="freight-muted">共 {{ adjustLogs.length }} 条（每次修改运费留痕）</span>
              </div>
              <n-data-table
                v-if="adjustLogs.length"
                size="small"
                :columns="adjustColumns"
                :data="adjustLogs"
                :row-key="adjustRowKey"
                :bordered="false"
                :single-line="false"
                :scroll-x="680"
              />
              <n-empty v-else description="暂无费用调整记录（未修改过运费）" style="padding: 16px 0" />
            </div>
          </template>
          <div v-else class="freight-drawer-skeleton">
            <n-skeleton text width="40%" />
            <n-skeleton text :repeat="6" />
          </div>
        </n-spin>
        <template v-if="drawerBill && isPending(drawerBill) && (can('freight:adjust') || can('freight:reconcile'))" #footer>
          <div class="freight-drawer__footer">
            <n-button v-if="can('freight:adjust')" @click="drawerAdjust">修改运费</n-button>
            <n-button v-if="can('freight:reconcile')" type="primary" @click="drawerReconcile">确认对账</n-button>
          </div>
        </template>
      </n-drawer-content>
    </n-drawer>

    <!-- 修改运费弹窗（仅待对账可改） -->
    <n-modal
      v-model:show="showAdjustModal"
      preset="card"
      class="form-modal freight-adjust-modal"
      title="修改运费"
      :bordered="false"
      :style="{ width: '640px', maxWidth: '94vw' }"
      :mask-closable="false"
    >
      <table v-if="adjustTarget" class="freight-adjust-table" aria-label="核对参考">
        <tbody>
          <tr>
            <th scope="row">运费单号</th>
            <td translate="no">{{ adjustTarget.freight_no }}</td>
          </tr>
          <tr>
            <th scope="row">当前待核运费（元）</th>
            <td>
              <span class="freight-adjust-table__number">{{ adjustFreightText }}</span>
              <n-tag size="small" :bordered="false" class="freight-adjust-table__source">
                {{ adjustSourceBadge.label }}
              </n-tag>
            </td>
          </tr>
          <tr>
            <th scope="row">系统计算费用（元）</th>
            <td>
              <span class="freight-adjust-table__number">{{ adjustCalcFreightText }}</span>
              <span class="freight-adjust-table__note">（{{ adjustCalcSubLabel }}）</span>
            </td>
          </tr>
          <tr>
            <th scope="row">异常费用（元）</th>
            <td class="freight-adjust-table__number">{{ adjustExceptionFeeText }}</td>
          </tr>
          <tr>
            <th scope="row">异常原因</th>
            <td :class="{ 'freight-adjust-table__empty': !adjustTarget.exception_desc?.trim() }">
              {{ adjustExceptionDescText }}
            </td>
          </tr>
        </tbody>
      </table>

      <n-form
        ref="adjustFormRef"
        :model="adjustForm"
        :rules="adjustRules"
        label-placement="left"
        label-width="148"
        label-align="right"
        require-mark-placement="left"
        autocomplete="off"
        class="freight-adjust__form"
      >
        <n-form-item label="修改后运费（元）" path="amount">
          <n-input-number
            v-model:value="adjustForm.amount"
            :min="0.01"
            :precision="2"
            placeholder="请输入金额，例如 700.00…"
            :input-props="{ name: 'adjust-freight', inputmode: 'decimal', autocomplete: 'off' }"
            class="freight-adjust__num"
          />
        </n-form-item>
        <n-form-item label="调整原因" path="reason">
          <n-input
            v-model:value="adjustForm.reason"
            type="textarea"
            :rows="3"
            maxlength="255"
            show-count
            placeholder="请说明调整原因…"
            :input-props="{ name: 'adjust-reason', autocomplete: 'off' }"
          />
        </n-form-item>
      </n-form>
      <n-alert type="info" class="freight-adjust__tip">
        确认对账后，修改金额才写入结算运费。
      </n-alert>
      <template #footer>
        <div class="modal-footer">
          <n-button :disabled="adjustSubmitting" @click="showAdjustModal = false">取消</n-button>
          <n-button type="primary" :loading="adjustSubmitting" @click="submitAdjust">确认修改</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 确认对账 -->
    <ConfirmAction
      v-model:show="showReconcileConfirm"
      title="确认对账"
      :content="`确认与承运商完成运费单 ${reconcileTarget?.freight_no ?? ''} 的对账？本次将以 ¥${money(pendingSettlementFreight(reconcileTarget))} 作为结算运费，对账后不可再修改。`"
      confirm-text="确认对账"
      :loading="reconcileSubmitting"
      :auto-close="false"
      @confirm="submitReconcile"
    />
  </div>
</template>

<style scoped>
.query-card__toggle-icon {
  width: 14px;
  height: 14px;
  margin-left: 6px;
  vertical-align: -2px;
}

.freight-error {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 16px 0;
  color: #d03050;
  font-size: 14px;
}

.freight-error--drawer {
  justify-content: flex-start;
  padding: 12px 0;
}

.freight-muted {
  color: #999999;
  font-size: 12px;
}

.freight-section {
  margin-top: 4px;
}

.freight-section__header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}

.freight-section__header .stp-section-title {
  margin-bottom: 0;
}

:deep(.freight-adjust-cell) {
  color: #f0a020;
  font-weight: 600;
}

.freight-drawer-skeleton {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.freight-drawer__footer {
  display: flex;
  justify-content: flex-end;
  gap: 20px;
}

.freight-adjust-modal {
  overscroll-behavior: contain;
}

.freight-adjust-table {
  width: 100%;
  table-layout: fixed;
  border-spacing: 0;
  overflow: hidden;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
  font-size: 14px;
}

.freight-adjust-table th,
.freight-adjust-table td {
  padding: 10px 14px;
  border-bottom: 1px solid #e5e7eb;
  line-height: 1.6;
  text-align: left;
  vertical-align: middle;
}

.freight-adjust-table th {
  width: 176px;
  background: #fafafa;
  border-right: 1px solid #e5e7eb;
  color: #666666;
  font-weight: 500;
}

.freight-adjust-table td {
  color: #333333;
  overflow-wrap: anywhere;
}

.freight-adjust-table tr:last-child th,
.freight-adjust-table tr:last-child td {
  border-bottom: 0;
}

.freight-adjust-table__number {
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.freight-adjust-table__source,
.freight-adjust-table__note {
  margin-left: 8px;
}

.freight-adjust-table__note {
  color: #999999;
  font-size: 12px;
}

.freight-adjust-table__empty {
  color: #999999 !important;
}

.freight-adjust__form {
  margin-top: 18px;
}

.freight-adjust__tip {
  margin-top: 4px;
}

.freight-adjust__num {
  width: 100%;
}

@media (max-width: 560px) {
  .freight-adjust-table th {
    width: 140px;
  }

  .freight-adjust-table th,
  .freight-adjust-table td {
    padding: 9px 10px;
    font-size: 13px;
  }
}
</style>
