<script setup lang="ts">
import { h, onActivated, onMounted, reactive, ref } from 'vue'
import type { DataTableColumns, SelectOption } from 'naive-ui'
import { NButton, NTag, useMessage } from 'naive-ui'
import PageTable from '@/components/PageTable.vue'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import TaskDetailDrawer from '@/views/dispatch/tasks/TaskDetailDrawer.vue'
import { listTransportExceptions, reviewTransportException } from '@/services/exceptions'
import { listAllCarriers } from '@/services/carriers'
import { ApiError } from '@/services/http'
import { can } from '@/services/portal'
import { datetime } from '@/utils/format'
import type {
  TransportException,
  TransportExceptionQuery,
  TransportExceptionStatus,
} from '@/types/api'

interface PageTableHandle {
  refresh: () => Promise<void>
}

const message = useMessage()
const tableRef = ref<PageTableHandle | null>(null)
const filters = reactive({
  task_no: '',
  vin: '',
  apply_no: '',
  carrier_id: null as number | null,
  exception_type: null as string | null,
  status: null as TransportExceptionStatus | null,
  reportRange: null as [string, string] | null,
})
// 筛选区收起/展开：收起仅显示首行高频条件，已填值不丢失
const filterExpanded = ref(false)
const carrierOptions = ref<SelectOption[]>([])

async function loadCarrierOptions() {
  try {
    const carriers = await listAllCarriers()
    carrierOptions.value = carriers.map(c => ({ label: c.carrier_name, value: c.id }))
  } catch {
    carrierOptions.value = []
  }
}

let skipCarrierActivation = false
onMounted(() => {
  skipCarrierActivation = true
  loadCarrierOptions()
})
onActivated(() => {
  if (skipCarrierActivation) {
    skipCarrierActivation = false
    return
  }
  loadCarrierOptions()
})
const applied = ref<TransportExceptionQuery & { _t: number }>({ _t: 0 })
const exceptionTypeOptions: SelectOption[] = ['发运前异常', '在途异常', '签收异常']
  .map(value => ({ label: value, value }))
const statusOptions: SelectOption[] = [
  { label: '待审批', value: 'PENDING' },
  { label: '已通过', value: 'APPROVED' },
  { label: '已驳回', value: 'REJECTED' },
]
const reviewResultOptions: SelectOption[] = [
  { label: '通过', value: 'APPROVED' },
  { label: '驳回', value: 'REJECTED' },
]

function applyFilters() {
  applied.value = {
    task_no: filters.task_no.trim() || undefined,
    vin: filters.vin.trim() || undefined,
    apply_no: filters.apply_no.trim() || undefined,
    carrier_id: filters.carrier_id,
    exception_type: filters.exception_type || undefined,
    status: filters.status,
    report_start: filters.reportRange?.[0],
    report_end: filters.reportRange?.[1],
    _t: Date.now(),
  }
}

function resetFilters() {
  filters.task_no = ''
  filters.vin = ''
  filters.apply_no = ''
  filters.carrier_id = null
  filters.exception_type = null
  filters.status = null
  filters.reportRange = null
  applyFilters()
}

async function fetchExceptions({ page, pageSize }: { page: number; pageSize: number }) {
  const query = { ...applied.value } as TransportExceptionQuery & { _t?: number }
  delete query._t
  const result = await listTransportExceptions({ ...query, page, size: pageSize })
  return { list: result.list ?? [], total: result.total ?? 0 }
}

const statusLabels: Record<TransportExceptionStatus, string> = {
  PENDING: '待审批',
  APPROVED: '已通过',
  REJECTED: '已驳回',
}

function statusTagType(status: TransportExceptionStatus) {
  return status === 'APPROVED' ? 'success' : status === 'REJECTED' ? 'error' : 'warning'
}

function statusTag(status: TransportExceptionStatus) {
  return h(NTag, { type: statusTagType(status), size: 'small', bordered: false }, { default: () => statusLabels[status] })
}

function openTask(row: TransportException) {
  taskDetailId.value = row.task_id
  showTaskDetail.value = true
}

function canReview(row: TransportException) {
  return row.status === 'PENDING' && can('exceptions:review')
}

function openReview(row: TransportException) {
  selected.value = row
  mode.value = canReview(row) ? 'review' : 'detail'
  reviewForm.result = 'APPROVED'
  reviewForm.approvedArriveTime = delayedArriveTime(row)
  reviewForm.reviewComment = ''
  showModal.value = true
}

const columns: DataTableColumns<TransportException> = [
  { title: '异常编号', key: 'report_no', width: 180, fixed: 'left', ellipsis: { tooltip: true } },
  {
    title: '任务单号',
    key: 'task_no',
    width: 150,
    render: (row) => h(NButton, { text: true, type: 'primary', onClick: () => openTask(row) }, { default: () => row.task_no }),
  },
  { title: 'VIN', key: 'vin', width: 180, ellipsis: { tooltip: true }, render: (row) => row.vin || '—' },
  { title: '发运申请号', key: 'apply_no', width: 170, ellipsis: { tooltip: true }, render: (row) => row.apply_no || '—' },
  { title: '承运商', key: 'carrier_name', width: 140, ellipsis: { tooltip: true }, render: (row) => row.carrier_name || '—' },
  { title: '异常类型', key: 'exception_type', width: 130, ellipsis: { tooltip: true } },
  { title: '申报延期', key: 'delay_days', width: 100, render: (row) => `${Number(row.delay_days || 0)} 天` },
  { title: '异常原因', key: 'reason', width: 220, ellipsis: { tooltip: true } },
  {
    title: '审批前预计到达时间',
    key: 'before_predicted_arrive_time',
    width: 170,
    render: (row) => beforeArriveTime(row) ? datetime(beforeArriveTime(row)!) : '—',
  },
  {
    title: '延期后预计到达时间',
    key: 'approved_arrive_time',
    width: 170,
    render: (row) => delayedArriveTime(row) ?? '—',
  },
  { title: '审批状态', key: 'status', width: 100, render: (row) => statusTag(row.status) },
  { title: '上报人', key: 'reporter', width: 100, ellipsis: { tooltip: true }, render: (row) => row.reporter || '—' },
  { title: '上报时间', key: 'report_time', width: 170, render: (row) => datetime(row.report_time) },
  { title: '审批人', key: 'reviewer_name', width: 100, ellipsis: { tooltip: true }, render: (row) => row.reviewer_name || '—' },
  { title: '审批时间', key: 'review_time', width: 170, render: (row) => row.review_time ? datetime(row.review_time) : '—' },
  {
    title: '操作',
    key: 'actions',
    width: 90,
    fixed: 'right',
    align: 'center',
    render: (row) => h(
      NButton,
      { size: 'small', quaternary: true, type: 'primary', onClick: () => openReview(row) },
      { default: () => canReview(row) ? '审批' : '详情' },
    ),
  },
]

const showModal = ref(false)
const mode = ref<'review' | 'detail'>('detail')
const selected = ref<TransportException | null>(null)
const submitting = ref(false)
const reviewForm = reactive({
  result: 'APPROVED' as 'APPROVED' | 'REJECTED',
  approvedArriveTime: null as string | null,
  reviewComment: '',
})
const showTaskDetail = ref(false)
const taskDetailId = ref<number | null>(null)

function pad(value: number) {
  return String(value).padStart(2, '0')
}

/** 本次审批前的预计到达时间：已通过取审批时保存的快照，待审批/已驳回取任务当前预测到达时间 */
function beforeArriveTime(row: TransportException) {
  return row.before_predicted_arrive_time || row.current_predicted_arrive_time || null
}

/** 本次申报延期后的预计到达时间：审批前预计到达时间 + 申报延期天数 */
function delayedArriveTime(row: TransportException) {
  const base = beforeArriveTime(row)
  if (!base) return null
  const date = new Date(base.replace(' ', 'T'))
  if (Number.isNaN(date.getTime())) return null
  date.setTime(date.getTime() + Number(row.delay_days || 0) * 24 * 60 * 60 * 1000)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

async function submitReview() {
  const row = selected.value
  if (!row || submitting.value) return
  if (reviewForm.result === 'APPROVED' && !reviewForm.approvedArriveTime) {
    message.warning('审批前预计到达时间缺失，无法审批通过')
    return
  }
  if (reviewForm.result === 'REJECTED' && !reviewForm.reviewComment.trim()) {
    message.warning('驳回时请填写审批意见')
    return
  }
  submitting.value = true
  try {
    const env = await reviewTransportException(row.id, {
      result: reviewForm.result,
      reviewComment: reviewForm.reviewComment.trim() || undefined,
      version: row.version,
    })
    message.success(env.message)
    showModal.value = false
    await tableRef.value?.refresh()
  } catch (error) {
    message.error(error instanceof Error ? error.message : '审批失败，请稍后重试')
    if (error instanceof ApiError && error.code === 'D0001') {
      showModal.value = false
      await tableRef.value?.refresh()
    }
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="stp-page">
    <n-card class="query-card" :bordered="false">
      <QueryBar>
        <QueryField label="任务单号">
          <n-input v-model:value="filters.task_no" clearable placeholder="请输入任务单号" @keydown.enter="applyFilters" />
        </QueryField>
        <QueryField label="VIN">
          <n-input v-model:value="filters.vin" clearable placeholder="请输入 VIN" @keydown.enter="applyFilters" />
        </QueryField>
        <QueryField label="异常类型">
          <n-select v-model:value="filters.exception_type" clearable :options="exceptionTypeOptions" placeholder="全部类型" />
        </QueryField>
        <QueryField label="审批状态">
          <n-select v-model:value="filters.status" clearable :options="statusOptions" placeholder="全部状态" />
        </QueryField>
        <QueryField label="上报时间" wide>
          <n-date-picker
            v-model:formatted-value="filters.reportRange"
            type="daterange"
            value-format="yyyy-MM-dd"
            clearable
          />
        </QueryField>
        <QueryField v-show="filterExpanded" label="发运申请号">
          <n-input v-model:value="filters.apply_no" clearable placeholder="请输入发运申请号" @keydown.enter="applyFilters" />
        </QueryField>
        <QueryField v-show="filterExpanded" label="承运商">
          <n-select
            v-model:value="filters.carrier_id"
            clearable
            filterable
            :options="carrierOptions"
            placeholder="请选择承运商"
          />
        </QueryField>
        <template #actions>
          <n-button @click="resetFilters">重置</n-button>
          <n-button type="primary" @click="applyFilters">查询</n-button>
          <n-button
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

    <n-card class="table-card" :bordered="false">
      <div class="table-toolbar">
        <span class="table-toolbar__hint">通过后按审批时最新预测到达时间加本次申报延期天数计算；已到达任务同步重算延期时间，实际到达时间与运输状态不变。</span>
      </div>
      <PageTable
        ref="tableRef"
        :columns="columns"
        :remote="fetchExceptions"
        :query="applied"
        :init-page-size="20"
        :scroll-x="2340"
      />
    </n-card>

    <n-modal
      v-model:show="showModal"
      preset="card"
      :title="`${mode === 'review' ? '异常审批' : '异常详情'} · ${selected?.report_no ?? ''}`"
      class="form-modal"
      :style="{ width: '760px', maxWidth: '94vw' }"
      :mask-closable="false"
    >
      <template v-if="selected">
        <n-descriptions bordered :column="2" size="small" label-placement="left" class="exception-detail">
          <n-descriptions-item label="任务单号">{{ selected.task_no }}</n-descriptions-item>
          <n-descriptions-item label="异常类型">{{ selected.exception_type }}</n-descriptions-item>
          <n-descriptions-item label="申报延期">{{ Number(selected.delay_days || 0) }} 天</n-descriptions-item>
          <n-descriptions-item label="审批状态">
            <n-tag :type="statusTagType(selected.status)" size="small" :bordered="false">
              {{ statusLabels[selected.status] }}
            </n-tag>
          </n-descriptions-item>
          <n-descriptions-item label="审批前预计到达时间">{{ beforeArriveTime(selected) ? datetime(beforeArriveTime(selected)!) : '—' }}</n-descriptions-item>
          <n-descriptions-item v-if="mode === 'detail'" label="延期后预计到达时间">{{ delayedArriveTime(selected) || '—' }}</n-descriptions-item>
          <n-descriptions-item label="上报人">{{ selected.reporter || '—' }}</n-descriptions-item>
          <n-descriptions-item label="上报时间" :span="mode === 'review' ? 2 : 1">{{ selected.report_time }}</n-descriptions-item>
          <n-descriptions-item v-if="mode === 'detail'" label="审批人">{{ selected.reviewer_name || '—' }}</n-descriptions-item>
          <n-descriptions-item v-if="mode === 'detail'" label="审批时间">{{ selected.review_time || '—' }}</n-descriptions-item>
          <n-descriptions-item label="异常原因" :span="2">
            <span class="exception-pre-wrap exception-reason-text">{{ selected.reason || '—' }}</span>
          </n-descriptions-item>
          <n-descriptions-item v-if="selected.attachments?.length" label="异常附件" :span="2">
            <div class="exception-attachments">
              <a v-for="(url, index) in selected.attachments" :key="url" :href="url" target="_blank" rel="noopener noreferrer">
                附件 {{ index + 1 }}
              </a>
            </div>
          </n-descriptions-item>
          <n-descriptions-item v-if="mode === 'detail'" label="审批意见" :span="2">
            <span class="exception-pre-wrap exception-reason-text">{{ selected.review_comment || '—' }}</span>
          </n-descriptions-item>
        </n-descriptions>

        <n-form
          v-if="mode === 'review'"
          label-placement="left"
          label-width="140"
          require-mark-placement="left"
          class="exception-review-form"
        >
          <n-form-item label="审批结果" required>
            <n-select
              v-model:value="reviewForm.result"
              :options="reviewResultOptions"
              style="width: 100%"
            />
          </n-form-item>
          <n-form-item v-if="reviewForm.result === 'APPROVED'" label="延期后预计到达时间" required>
            <div class="exception-form-field">
              <n-input :value="reviewForm.approvedArriveTime || '—'" readonly />
              <div class="exception-form-hint">按审批前预计到达时间加本次申报延期天数自动试算；通过后更新预测到达，已到达任务同步重算延期时间，实际到达时间不变。</div>
            </div>
          </n-form-item>
          <n-form-item :label="reviewForm.result === 'REJECTED' ? '审批意见（必填）' : '审批意见（选填）'">
            <n-input
              v-model:value="reviewForm.reviewComment"
              type="textarea"
              :rows="3"
              maxlength="500"
              show-count
              placeholder="请填写审批意见"
            />
          </n-form-item>
        </n-form>
      </template>
      <template #footer>
        <div class="modal-footer">
          <n-button v-if="mode === 'review'" type="primary" :loading="submitting" @click="submitReview">提交审批</n-button>
          <n-button :disabled="submitting" @click="showModal = false">关闭</n-button>
        </div>
      </template>
    </n-modal>

    <TaskDetailDrawer v-model:show="showTaskDetail" :task-id="taskDetailId" />
  </div>
</template>

<style scoped>
.query-card__toggle-icon {
  width: 14px;
  height: 14px;
  margin-left: 6px;
  vertical-align: -2px;
}

.exception-detail {
  margin-bottom: 18px;
}
.exception-reason-text {
  display: block;
  min-height: 56px;
}
.exception-review-form {
  padding-top: 16px;
  border-top: 1px solid #eef0f3;
}
.exception-form-field {
  width: 100%;
}
.exception-form-hint {
  margin-top: 6px;
  color: #8a919f;
  font-size: 12px;
  line-height: 1.6;
}
.exception-pre-wrap {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.exception-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
</style>
