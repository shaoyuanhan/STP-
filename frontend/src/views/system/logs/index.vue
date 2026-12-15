<script setup lang="ts">
import { computed, h, reactive, ref } from 'vue'
import type { DataTableColumns, SelectOption } from 'naive-ui'
import { NButton, NTag, NTooltip, useDialog, useMessage } from 'naive-ui'
import PageTable from '@/components/PageTable.vue'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import DetailSection from '@/components/DetailSection.vue'
import { getOperationLog, listSystemLogs } from '@/services/systemLogs'
import { getOutboundRecord, retryOutboundRecord } from '@/services/outboundRecords'
import { getInboundCall } from '@/services/inboundLogs'
import type { InboundCallLog, OperationLogDetail, OutboundRetryRecord, SystemLogEntry, SystemLogQuery } from '@/types/api'
import { datetime } from '@/utils/format'

interface PageTableHandle {
  refresh: () => Promise<void>
}

type AppliedQuery = SystemLogQuery & { _t: number }

const message = useMessage()
const dialog = useDialog()

const OUTBOUND_BIZ_TYPES: Record<string, string> = {
  TASK_PUSH_SQ: '发运任务推送狮桥',
  TASK_CANCEL_PUSH_SQ: '取消派单推送狮桥',
  EXCEPTION_REVIEW_PUSH_SQ: '异常审批结果推送狮桥',
  RECEIPT_PUSH_CRM: '回单推送CRM',
  OUTBOUND_PUSH_WMS: '出库推送WMS',
  ESIGN_CREATE_PUSH_CRM: '提车通知CRM创建电子签',
}
const OUTBOUND_API_NAMES: Record<string, string> = {
  TASK_PUSH_SQ: '/open-api/task/push',
  TASK_CANCEL_PUSH_SQ: '/open-api/task/cancel-push',
  EXCEPTION_REVIEW_PUSH_SQ: '/open-api/transport-exception/review-result',
  RECEIPT_PUSH_CRM: '/open-api/receipt/push',
  OUTBOUND_PUSH_WMS: '/open-api/outbound/notify',
  ESIGN_CREATE_PUSH_CRM: '/open-api/esign/create',
}
const INBOUND_BIZ_TYPES: Record<string, string> = {
  TASK_RECEIVE: '发运任务下发',
  TASK_CANCEL: '发运任务取消',
  TASK_CANCEL_CHECK: '取消校验',
  ESIGN_SYNC: '电子签同步',
  RECEIPT_SYNC: '回单同步',
  DRIVER_SYNC: '司机信息同步',
  TRACKING_REPORT: '在途点位上报',
  DRIVER_ARRIVE: '司机到达上报',
  TASK_ACCEPT: '承运商接单上报',
  TASK_CANCEL_ACCEPT: '承运商取消接单上报',
  TASK_PICKUP: '提车上报',
  TASK_EXCEPTION: '运输异常上报',
  TASK_FINISH: '司机完结上报',
  OUTBOUND_STATUS: '出库状态推送',
}
const INTERNAL_BIZ_TYPES: Record<string, string> = {
  MANUAL_TASK_CREATE: '手工创建发运任务',
  MANUAL_TASK_EDIT: '编辑手工任务',
  TASK_ROUTE_EDIT: '编辑起终点',
  MANUAL_TASK_CANCEL: '取消手工任务',
  TASK_DISPATCH: '派单',
  TASK_BATCH_DISPATCH: '批量派单',
  TASK_REASSIGN: '改派',
  TASK_CANCEL_DISPATCH: '取消派单',
  TASK_EXCEPTION_REVIEW: '异常审批',
  CARRIER_FREIGHT_RULE_SAVE: '承运商计费标准变更',
  DEFAULT_FREIGHT_RULE_SAVE: '默认计费标准变更',
  ACCOUNT_CREATE: '新增账号',
  ACCOUNT_UPDATE: '编辑账号',
  ROLE_CREATE: '新增角色',
  ROLE_UPDATE: '编辑角色',
  ROLE_PERMISSIONS: '配置角色功能权限',
  ROLE_DATA_SCOPE: '配置角色数据权限',
  CARRIER_CREATE: '新增承运商',
  CARRIER_UPDATE: '编辑承运商',
  CARRIER_STATUS: '启用/停用承运商',
  DRIVER_IMPORT: '导入司机',
  DRIVER_CREATE: '新增司机',
  DRIVER_UPDATE: '编辑司机',
  DRIVER_STATUS: '启用/停用司机',
  PICKUP_POINT_CREATE: '新增发运地点',
  PICKUP_POINT_UPDATE: '编辑发运地点',
  PICKUP_POINT_DELETE: '删除发运地点',
  FREIGHT_ADJUST: '修改运费',
  FREIGHT_RECONCILE: '确认对账',
}
const BIZ_TYPE_LABELS: Record<string, string> = { ...OUTBOUND_BIZ_TYPES, ...INBOUND_BIZ_TYPES, ...INTERNAL_BIZ_TYPES }
// 筛选下拉展示接口名称：外呼＝请求地址，入站＝接口中文名
const API_NAME_LABELS: Record<string, string> = { ...OUTBOUND_API_NAMES, ...INBOUND_BIZ_TYPES }

const SYSTEM_LABELS: Record<string, string> = {
  STP: 'STP',
  CRM: 'CRM',
  SQ: '狮桥 TMS',
  SHIQIAO: '狮桥 TMS',
  WMS: 'WMS',
}
const systemOptions = [
  { value: 'STP', label: 'STP' },
  { value: 'CRM', label: 'CRM' },
  { value: 'SHIQIAO', label: '狮桥 TMS' },
  { value: 'WMS', label: 'WMS' },
]
const OUTBOUND_STATUS_META = {
  WAIT: { label: '待重试', type: 'warning' },
  SUCCESS: { label: '调用成功', type: 'success' },
  FAIL: { label: '调用失败', type: 'error' },
} as const
const INBOUND_RESULT_META = {
  SUCCESS: { label: '处理成功', type: 'success' },
  FAIL: { label: '处理失败', type: 'error' },
} as const
const INTERNAL_RESULT_META = {
  SUCCESS: { label: '操作成功', type: 'success' },
  FAIL: { label: '操作失败', type: 'error' },
} as const

const directionOptions = [
  { value: 'OUTBOUND', label: '外呼' },
  { value: 'INBOUND', label: '入站' },
  { value: 'INTERNAL', label: '平台操作' },
]
const bizTypeOptions: SelectOption[] = [
  {
    type: 'group',
    label: '外呼',
    key: 'group-outbound',
    children: Object.entries(OUTBOUND_API_NAMES).map(([value, label]) => ({ value, label })),
  },
  {
    type: 'group',
    label: '入站',
    key: 'group-inbound',
    children: Object.entries(INBOUND_BIZ_TYPES).map(([value, label]) => ({ value, label })),
  },
  {
    type: 'group',
    label: '平台操作',
    key: 'group-internal',
    children: Object.entries(INTERNAL_BIZ_TYPES).map(([value, label]) => ({ value, label })),
  },
]
const resultOptions = [
  { value: 'SUCCESS', label: '成功' },
  { value: 'FAIL', label: '失败' },
  { value: 'WAIT', label: '待重试' },
]

const tableRef = ref<PageTableHandle | null>(null)
const filters = reactive({
  direction: null as string | null,
  biz_no: '',
  biz_type: null as string | null,
  source_system: null as string | null,
  target_system: null as string | null,
  result: null as string | null,
  range: null as [number, number] | null,
})
const applied = ref<AppliedQuery>({ _t: 0 })

const detailOpen = ref(false)
const detailLoading = ref(false)
const detailDirection = ref<'OUTBOUND' | 'INBOUND' | 'INTERNAL'>('OUTBOUND')
const outboundDetail = ref<OutboundRetryRecord | null>(null)
const inboundDetail = ref<InboundCallLog | null>(null)
const operationDetail = ref<OperationLogDetail | null>(null)
const retrying = ref(false)

function bizTypeLabel(value?: string | null) {
  return value ? BIZ_TYPE_LABELS[value] || value : '-'
}

function systemLabel(value?: string | null) {
  return value ? SYSTEM_LABELS[value] || value : '-'
}

function directionTag(value: string) {
  if (value === 'OUTBOUND') {
    return h(NTag, { size: 'small', type: 'info', bordered: false }, { default: () => '外呼' })
  }
  if (value === 'INTERNAL') {
    return h(NTag, { size: 'small', type: 'success', bordered: false }, { default: () => '平台操作' })
  }
  return h(NTag, { size: 'small', type: 'default', bordered: false }, { default: () => '入站' })
}

function resultMeta(row: SystemLogEntry) {
  if (row.direction === 'OUTBOUND') {
    return OUTBOUND_STATUS_META[(row.resultStatus || '') as keyof typeof OUTBOUND_STATUS_META]
      || { label: row.resultStatus || '-', type: 'default' as const }
  }
  if (row.direction === 'INTERNAL') {
    return INTERNAL_RESULT_META[(row.resultStatus || '') as keyof typeof INTERNAL_RESULT_META]
      || { label: row.resultStatus || '-', type: 'default' as const }
  }
  return INBOUND_RESULT_META[(row.resultStatus || '') as keyof typeof INBOUND_RESULT_META]
    || { label: row.resultStatus || '-', type: 'default' as const }
}

function resultTag(row: SystemLogEntry) {
  const meta = resultMeta(row)
  return h(NTag, { size: 'small', type: meta.type, bordered: false }, { default: () => meta.label })
}

function endpointCell(row: SystemLogEntry) {
  if (row.direction === 'OUTBOUND') return row.requestUrl || '-'
  return row.apiName || row.apiPath || '-'
}

function retryCountCell(row: SystemLogEntry) {
  if (row.direction !== 'OUTBOUND') return '-'
  return `${row.retryCount ?? 0}/${row.maxRetryCount ?? 0}`
}

function nextRetryCell(row: SystemLogEntry) {
  if (row.direction !== 'OUTBOUND') return '-'
  return row.nextRetryTime ? datetime(row.nextRetryTime) : '-'
}

function durationCell(row: SystemLogEntry) {
  if (row.direction === 'OUTBOUND') return '-'
  return row.duration != null ? `${row.duration} ms` : '-'
}

function canRetryRow(row: SystemLogEntry) {
  return row.direction === 'OUTBOUND' && row.resultStatus === 'FAIL' && row.canRetry === true
}

function localDateTime(timestamp: number) {
  const date = new Date(timestamp)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function buildQuery(): SystemLogQuery {
  return {
    direction: filters.direction,
    bizNo: filters.biz_no.trim(),
    bizType: filters.biz_type,
    sourceSystem: filters.source_system,
    targetSystem: filters.target_system,
    result: filters.result,
    startTime: filters.range ? localDateTime(filters.range[0]) : '',
    endTime: filters.range ? localDateTime(filters.range[1]) : '',
  }
}

function search() {
  applied.value = { ...buildQuery(), _t: Date.now() }
}

function reset() {
  Object.assign(filters, {
    direction: null,
    biz_no: '',
    biz_type: null,
    source_system: null,
    target_system: null,
    result: null,
    range: null,
  })
  search()
}

async function openDetail(row: SystemLogEntry) {
  detailOpen.value = true
  detailLoading.value = true
  detailDirection.value = row.direction
  outboundDetail.value = null
  inboundDetail.value = null
  operationDetail.value = null
  try {
    if (row.direction === 'OUTBOUND') {
      outboundDetail.value = await getOutboundRecord(row.id)
    } else if (row.direction === 'INTERNAL') {
      operationDetail.value = await getOperationLog(row.id)
    } else {
      inboundDetail.value = await getInboundCall(row.id)
    }
  } finally {
    detailLoading.value = false
  }
}

function confirmRetry(row: SystemLogEntry) {
  if (!canRetryRow(row) || retrying.value) return
  const retryCount = row.retryCount ?? 0
  const maxRetryCount = row.maxRetryCount ?? 0
  dialog.warning({
    title: '立即重试',
    content: `确认对「${bizTypeLabel(row.bizType)} / ${row.bizNo || '—'}」按原报文立即重新发起外呼？自动重试已达上限（${retryCount}/${maxRetryCount}）。成功后记录转为调用成功；仍失败则保持当前状态、仅刷新最近错误。`,
    positiveText: '确认重试',
    negativeText: '取消',
    onPositiveClick: async () => {
      retrying.value = true
      try {
        const result = await retryOutboundRecord(row.id)
        if (result.result_status === 'SUCCESS') {
          message.success(result.message)
        } else {
          message.error(result.message)
        }
        await Promise.all([
          tableRef.value?.refresh(),
          detailOpen.value && detailDirection.value === 'OUTBOUND' && outboundDetail.value?.id === row.id
            ? getOutboundRecord(row.id).then((updated) => { outboundDetail.value = updated })
            : Promise.resolve(),
        ])
      } catch (error) {
        message.error(error instanceof Error ? error.message : '重试失败，请稍后重试')
      } finally {
        retrying.value = false
      }
    },
  })
}

function prettyJson(value?: string | null) {
  if (!value) return '-'
  try {
    return JSON.stringify(JSON.parse(value), null, 2)
  } catch {
    return value
  }
}

const columns = computed<DataTableColumns<SystemLogEntry>>(() => [
  {
    title: '调用时间',
    key: 'createAt',
    width: 170,
    fixed: 'left',
    render: (row) => datetime(row.createAt),
  },
  {
    title: '方向',
    key: 'direction',
    width: 70,
    align: 'center',
    render: (row) => directionTag(row.direction),
  },
  {
    title: '操作类型',
    key: 'bizTypeLabel',
    width: 165,
    render: (row) => bizTypeLabel(row.bizType),
  },
  {
    title: '业务单号',
    key: 'bizNo',
    width: 145,
    ellipsis: { tooltip: true },
    render: (row) => row.bizNo || '-',
  },
  {
    title: '业务类型',
    key: 'taskTypeLabel',
    width: 110,
    render: (row) => row.taskTypeLabel || '-',
  },
  {
    title: 'VIN',
    key: 'vin',
    width: 190,
    ellipsis: { tooltip: true },
    render: (row) => row.vin || '-',
  },
  {
    title: '来源系统',
    key: 'sourceSystemLabel',
    width: 110,
    render: (row) => row.sourceSystemLabel || systemLabel(row.sourceSystem),
  },
  {
    title: '目标系统',
    key: 'targetSystemLabel',
    width: 110,
    render: (row) => row.targetSystemLabel || systemLabel(row.targetSystem),
  },
  {
    title: '操作人',
    key: 'createName',
    width: 100,
    ellipsis: { tooltip: true },
    render: (row) => row.createName || '-',
  },
  {
    title: '接口/地址',
    key: 'endpoint',
    width: 180,
    ellipsis: { tooltip: true },
    render: (row) => endpointCell(row),
  },
  {
    title: '结果',
    key: 'resultStatus',
    width: 100,
    align: 'center',
    render: (row) => resultTag(row),
  },
  {
    title: '失败原因',
    key: 'errorText',
    width: 220,
    ellipsis: { tooltip: true },
    render: (row) => row.errorText || '-',
  },
  {
    title: () => h(NTooltip, { trigger: 'hover' }, {
      trigger: () => h('span', { class: 'col-help' }, '重试次数'),
      default: () => '外呼已重试／最大自动重试次数；自动次数未用完时不可手动重试，达上限转为调用失败后可在列表操作里人工重试；入站记录不重试、显示「—」',
    }),
    key: 'retryCount',
    width: 95,
    align: 'center',
    render: (row) => retryCountCell(row),
  },
  {
    title: () => h(NTooltip, { trigger: 'hover' }, {
      trigger: () => h('span', { class: 'col-help' }, '下次重试时间'),
      default: () => '外呼待重试记录到达该时间后由系统自动重试；入站记录不重试、显示「—」',
    }),
    key: 'nextRetryTime',
    width: 165,
    render: (row) => nextRetryCell(row),
  },
  {
    title: '耗时',
    key: 'duration',
    width: 85,
    align: 'right',
    render: (row) => durationCell(row),
  },
  {
    title: '操作',
    key: '__actions',
    width: 120,
    fixed: 'right',
    render: (row) => {
      const actions = []
      if (canRetryRow(row)) {
        actions.push(h(NButton, {
          text: true,
          type: 'primary',
          size: 'tiny',
          disabled: retrying.value,
          style: { marginRight: '10px' },
          onClick: () => confirmRetry(row),
        }, { default: () => '重试' }))
      }
      actions.push(h(NButton, {
        text: true,
        type: 'primary',
        size: 'tiny',
        onClick: () => openDetail(row),
      }, { default: () => '详情' }))
      return actions
    },
  },
])
</script>

<template>
  <div class="logs-page">
    <n-alert class="page-notice" type="info" :bordered="false">
      系统日志统一记录 STP 与外部系统（CRM、狮桥 TMS、WMS）的双向接口调用，输入业务单号即可检索该单全部接口调用记录。外呼：STP 主动发起，待重试记录到达「下次重试时间」后自动补偿，失败顺延 5 分钟再试、达最大重试次数转调用失败终态；自动重试次数未用完时不可手动重试，已达最大次数并转为调用失败后可人工重试。入站：来源系统调用 STP，失败时 STP 返回错误响应、由来源系统自行重试，STP 侧仅记录排查、不提供重试。
    </n-alert>

    <QueryBar>
      <QueryField label="方向">
        <n-select v-model:value="filters.direction" :options="directionOptions" clearable placeholder="全部方向" />
      </QueryField>
      <QueryField label="来源系统">
        <n-select
          v-model:value="filters.source_system"
          :options="systemOptions"
          clearable
          filterable
          placeholder="全部来源"
        />
      </QueryField>
      <QueryField label="目标系统">
        <n-select
          v-model:value="filters.target_system"
          :options="systemOptions"
          clearable
          filterable
          placeholder="全部目标"
        />
      </QueryField>
      <QueryField label="业务单号">
        <n-input v-model:value="filters.biz_no" clearable placeholder="任务单号，检索该单全链路调用" @keyup.enter="search" />
      </QueryField>
      <QueryField label="接口名称">
        <n-select v-model:value="filters.biz_type" :options="bizTypeOptions" clearable placeholder="全部接口" />
      </QueryField>
      <QueryField label="结果">
        <n-select v-model:value="filters.result" :options="resultOptions" clearable placeholder="全部结果" />
      </QueryField>
      <QueryField label="调用时间" wide>
        <n-date-picker
          v-model:value="filters.range"
          type="datetimerange"
          clearable
          start-placeholder="开始时间"
          end-placeholder="结束时间"
        />
      </QueryField>
      <template #actions>
        <n-button @click="reset">重置</n-button>
        <n-button type="primary" @click="search">查询</n-button>
      </template>
    </QueryBar>

    <n-divider />

    <PageTable
      ref="tableRef"
      :columns="columns"
      :remote="({ page, pageSize }) => {
        const { _t, ...query } = applied
        return listSystemLogs({ ...query, page, size: pageSize })
      }"
      :query="applied"
      :scroll-x="1740"
      :init-page-size="20"
    />

    <n-drawer v-model:show="detailOpen" :width="760" placement="right">
      <n-drawer-content :native-scrollbar="false" closable>
        <template #header>{{ detailDirection === 'OUTBOUND' ? '外呼记录详情' : '入站调用详情' }}</template>
        <n-spin :show="detailLoading">
          <template v-if="detailDirection === 'OUTBOUND' && outboundDetail">
            <DetailSection title="调用信息" :column="2">
              <n-descriptions-item label="方向">外呼</n-descriptions-item>
              <n-descriptions-item label="操作类型">{{ bizTypeLabel(outboundDetail.bizType) }}</n-descriptions-item>
              <n-descriptions-item label="业务单号">{{ outboundDetail.bizNo }}</n-descriptions-item>
              <n-descriptions-item label="来源系统">STP</n-descriptions-item>
              <n-descriptions-item label="目标系统">{{ systemLabel(outboundDetail.targetSystem) }}</n-descriptions-item>
              <n-descriptions-item label="请求地址">{{ outboundDetail.requestUrl || '-' }}</n-descriptions-item>
              <n-descriptions-item label="状态">
                <n-tag :type="OUTBOUND_STATUS_META[outboundDetail.status].type" size="small" :bordered="false">
                  {{ OUTBOUND_STATUS_META[outboundDetail.status].label }}
                </n-tag>
              </n-descriptions-item>
              <n-descriptions-item label="重试次数">{{ outboundDetail.retryCount }}/{{ outboundDetail.maxRetryCount }}</n-descriptions-item>
              <n-descriptions-item label="下次重试时间">
                {{ outboundDetail.nextRetryTime ? datetime(outboundDetail.nextRetryTime) : '-' }}
              </n-descriptions-item>
              <n-descriptions-item label="创建人">{{ outboundDetail.createName || '-' }}</n-descriptions-item>
              <n-descriptions-item label="创建时间">{{ datetime(outboundDetail.createAt) }}</n-descriptions-item>
              <n-descriptions-item label="最近更新人">{{ outboundDetail.updateName || '-' }}</n-descriptions-item>
              <n-descriptions-item label="最近更新时间">{{ datetime(outboundDetail.updateAt) }}</n-descriptions-item>
              <n-descriptions-item v-if="outboundDetail.lastError" label="最近错误" :span="2">
                <span class="error-text">{{ outboundDetail.lastError }}</span>
              </n-descriptions-item>
            </DetailSection>

            <section v-if="outboundDetail.requestBody" class="payload-section">
              <h3>请求报文</h3>
              <pre>{{ prettyJson(outboundDetail.requestBody) }}</pre>
            </section>
            <section v-if="outboundDetail.responseBody" class="payload-section">
              <h3>响应报文</h3>
              <pre>{{ prettyJson(outboundDetail.responseBody) }}</pre>
            </section>
          </template>

          <template v-else-if="detailDirection === 'INBOUND' && inboundDetail">
            <DetailSection title="调用信息" :column="2">
              <n-descriptions-item label="方向">入站</n-descriptions-item>
              <n-descriptions-item label="来源系统">{{ inboundDetail.sourceSystemLabel }}</n-descriptions-item>
              <n-descriptions-item label="目标系统">STP</n-descriptions-item>
              <n-descriptions-item label="接口">{{ inboundDetail.apiName || '-' }}</n-descriptions-item>
              <n-descriptions-item label="接口路径">{{ inboundDetail.apiPath }}</n-descriptions-item>
              <n-descriptions-item label="操作类型">{{ inboundDetail.bizTypeLabel || bizTypeLabel(inboundDetail.bizType) }}</n-descriptions-item>
              <n-descriptions-item label="业务单号">{{ inboundDetail.bizNo || '-' }}</n-descriptions-item>
              <n-descriptions-item label="结果">
                <n-tag :type="INBOUND_RESULT_META[inboundDetail.resultStatus].type" size="small" :bordered="false">
                  {{ INBOUND_RESULT_META[inboundDetail.resultStatus].label }}
                </n-tag>
              </n-descriptions-item>
              <n-descriptions-item label="耗时">{{ inboundDetail.duration != null ? `${inboundDetail.duration} ms` : '-' }}</n-descriptions-item>
              <n-descriptions-item label="来源IP">{{ inboundDetail.sourceIp || '-' }}</n-descriptions-item>
              <n-descriptions-item label="调用时间">{{ datetime(inboundDetail.createAt) }}</n-descriptions-item>
              <n-descriptions-item
                v-if="inboundDetail.errorMessage"
                label="失败原因"
                :span="2"
              >
                <span class="error-text">{{ inboundDetail.errorMessage }}</span>
              </n-descriptions-item>
            </DetailSection>

            <section v-if="inboundDetail.requestBody" class="payload-section">
              <h3>请求报文</h3>
              <pre>{{ prettyJson(inboundDetail.requestBody) }}</pre>
            </section>
            <section v-if="inboundDetail.responseBody" class="payload-section">
              <h3>响应报文</h3>
              <pre>{{ prettyJson(inboundDetail.responseBody) }}</pre>
            </section>
          </template>

          <template v-else-if="detailDirection === 'INTERNAL' && operationDetail">
            <DetailSection title="操作信息" :column="2">
              <n-descriptions-item label="方向">平台操作</n-descriptions-item>
              <n-descriptions-item label="操作人">{{ operationDetail.operator || '-' }}</n-descriptions-item>
              <n-descriptions-item label="操作类型">{{ operationDetail.bizTypeLabel || bizTypeLabel(operationDetail.bizType) }}</n-descriptions-item>
              <n-descriptions-item label="业务单号">{{ operationDetail.bizNo || '-' }}</n-descriptions-item>
              <n-descriptions-item label="结果">
                <n-tag :type="INTERNAL_RESULT_META[operationDetail.resultStatus].type" size="small" :bordered="false">
                  {{ INTERNAL_RESULT_META[operationDetail.resultStatus].label }}
                </n-tag>
              </n-descriptions-item>
              <n-descriptions-item label="耗时">{{ operationDetail.duration != null ? `${operationDetail.duration} ms` : '-' }}</n-descriptions-item>
              <n-descriptions-item label="来源IP">{{ operationDetail.sourceIp || '-' }}</n-descriptions-item>
              <n-descriptions-item label="操作时间">{{ datetime(operationDetail.createAt) }}</n-descriptions-item>
              <n-descriptions-item
                v-if="operationDetail.errorMessage"
                label="失败原因"
                :span="2"
              >
                <span class="error-text">{{ operationDetail.errorMessage }}</span>
              </n-descriptions-item>
            </DetailSection>

            <section v-if="operationDetail.requestBody" class="payload-section">
              <h3>请求参数</h3>
              <pre>{{ prettyJson(operationDetail.requestBody) }}</pre>
            </section>
            <section v-if="operationDetail.responseBody" class="payload-section">
              <h3>返回结果</h3>
              <pre>{{ prettyJson(operationDetail.responseBody) }}</pre>
            </section>
          </template>
        </n-spin>
      </n-drawer-content>
    </n-drawer>
  </div>
</template>

<style scoped>
.logs-page {
  padding: 16px;
  background: #ffffff;
  container-type: inline-size;
}

.logs-page :deep(.n-data-table-th),
.logs-page :deep(.n-data-table-td) {
  padding-top: clamp(9px, calc(5px + 0.5cqw), 13px);
  padding-bottom: clamp(9px, calc(5px + 0.5cqw), 13px);
  font-size: clamp(13px, calc(11px + 0.35cqw), 15px);
}

.page-notice {
  margin-bottom: 16px;
}

.logs-page :deep(.col-help) {
  text-decoration: underline dotted;
  text-underline-offset: 3px;
  cursor: help;
}

.error-text {
  color: #d03050;
}

.payload-section {
  margin-bottom: 20px;
}

.payload-section h3 {
  margin: 0 0 10px;
  color: #2d3033;
  font-size: 14px;
}

.payload-section pre {
  max-height: 320px;
  margin: 0;
  padding: 14px;
  overflow: auto;
  border: 1px solid #e8eaee;
  border-radius: 6px;
  background: #f7f8fa;
  color: #374151;
  font-size: 12px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
