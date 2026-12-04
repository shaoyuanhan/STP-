<script setup lang="ts">
/**
 * 基础数据 - 承运商管理（契约 5.2 / 既有需求 9）
 *
 * - 列表：编码/名称/联系人/电话/合作路线/在册司机/状态/备注/创建日期 + 筛选（关键字/状态）
 * - 新增/编辑：编码 CAR-XXX 系统自动生成只读；名称必填（后端去重 A0002）；
 *   联系人必填；联系电话 PhoneInput（E.164）
 * - 停用/启用：ConfirmAction 二次确认；停用后不可被派单、不影响在途运单
 */
import { computed, h, nextTick, reactive, ref } from 'vue'
import type { DataTableColumns, FormInst, FormRules, SelectOption } from 'naive-ui'
import { NButton } from 'naive-ui'
import { useMessage } from 'naive-ui'
import PageTable from '@/components/PageTable.vue'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import StatusTag from '@/components/StatusTag.vue'
import ConfirmAction from '@/components/ConfirmAction.vue'
import PhoneInput from '@/components/PhoneInput.vue'
import DetailSection from '@/components/DetailSection.vue'
import FreightRulesModal from './FreightRulesModal.vue'
import { createCarrier, exportCarriers, getCarrier, listCarriers, updateCarrier, updateCarrierStatus } from '@/services/carriers'
import { can } from '@/services/portal'
import { dateOnly, datetime, formatPhone } from '@/utils/format'
import type { Carrier, CarrierPayload, CarrierQuery, CarrierStatus } from '@/types/api'

/** PageTable 实例句柄（refresh=保持当前页刷新，reload=回第一页） */
interface PageTableHandle {
  reload: () => Promise<void>
  refresh: () => Promise<void>
}

const message = useMessage()
const filterExpanded = ref(false)

function overtimeCount(value: number | null | undefined) {
  return h('span', { style: { color: '#d03050' } }, String(Number(value) || 0))
}

/**
 * 成功提示文案：优先用后端信封 message（正式环境由后端下发），
 * message 为空或占位（'success'）时才用前端兜底文案
 */
function envSuccessText(env: { message?: string | null }, fallback: string): string {
  const text = String(env?.message ?? '').trim()
  return text && text.toLowerCase() !== 'success' ? text : fallback
}

// ---------------- 筛选（按字段分项） ----------------
const filter = reactive<{
  carrier_name: string
  carrier_code: string
  contact_person: string
  contact_phone: string
  external_carrier_id: string
  status: number | null
}>({
  carrier_name: '',
  carrier_code: '',
  contact_person: '',
  contact_phone: '',
  external_carrier_id: '',
  status: null as number | null,
})

const statusOptions: SelectOption[] = [
  { label: '合作中', value: 1 },
  { label: '已停用', value: 0 },
]

/** 已应用的查询（查询按钮触发替换；_t 强制 PageTable 重新请求） */
type AppliedQuery = {
  carrier_name?: string
  carrier_code?: string
  contact_person?: string
  contact_phone?: string
  external_carrier_id?: string
  status?: CarrierStatus
  _t: number
}
const applied = ref<AppliedQuery>({ _t: 0 })

function buildAppliedQuery(): AppliedQuery {
  const trim = (v: string) => v.trim() || undefined
  return {
    carrier_name: trim(filter.carrier_name),
    carrier_code: trim(filter.carrier_code),
    contact_person: trim(filter.contact_person),
    contact_phone: trim(filter.contact_phone),
    external_carrier_id: trim(filter.external_carrier_id),
    status: filter.status === null ? undefined : (filter.status as CarrierStatus),
    _t: Date.now(),
  }
}

function handleSearch() {
  applied.value = buildAppliedQuery()
}

function handleReset() {
  filter.carrier_name = ''
  filter.carrier_code = ''
  filter.contact_person = ''
  filter.contact_phone = ''
  filter.external_carrier_id = ''
  filter.status = null
  applied.value = buildAppliedQuery()
}

// ---------------- 导出（当前筛选条件下的全量数据） ----------------
const exporting = ref(false)

async function handleExport() {
  if (exporting.value) return
  exporting.value = true
  try {
    const query = { ...applied.value } as Record<string, unknown>
    delete query._t
    const filename = await exportCarriers(query as CarrierQuery)
    message.success(`已导出：${filename}`)
  } catch (error) {
    message.error(error instanceof Error ? error.message : '导出失败，请稍后重试')
  } finally {
    exporting.value = false
  }
}

// ---------------- 列表 ----------------
const tableRef = ref<PageTableHandle | null>(null)

async function fetchCarriers({ page, pageSize }: { page: number; pageSize: number }) {
  const { _t, ...query } = applied.value
  return listCarriers({ page, size: pageSize, ...query })
}

const columns: DataTableColumns<Carrier> = [
  { title: '承运商编码', key: 'carrier_code', width: 108 },
  {
    title: '第三方承运商ID',
    key: 'external_carrier_id',
    width: 150,
    ellipsis: { tooltip: true },
    render: (row) => row.external_carrier_id || '-',
  },
  { title: '承运商名称', key: 'carrier_name', width: 170, ellipsis: { tooltip: true } },
  { title: '联系人', key: 'contact_person', width: 96 },
  {
    title: '联系电话',
    key: 'contact_phone',
    width: 150,
    render: (row) => formatPhone(row.contact_phone),
  },
  {
    title: '合作路线',
    key: 'cooperation_routes',
    width: 150,
    ellipsis: { tooltip: true },
    render: (row) => row.cooperation_routes || '-',
  },
  {
    title: '在册司机',
    key: 'driver_count',
    width: 86,
    render: (row) => String(row.driver_count ?? 0),
  },
  { title: '准点', key: 'arrived_punctual', width: 72, align: 'right', render: (row) => String(Number(row.arrived_punctual) || 0) },
  { title: '到达晚点', key: 'arrived_late', width: 88, align: 'right', render: (row) => String(Number(row.arrived_late) || 0) },
  { title: '到达超时', key: 'arrived_over', width: 88, align: 'right', render: (row) => overtimeCount(row.arrived_over) },
  { title: '准点率', key: 'on_time_rate', width: 80, align: 'right', render: (row) => row.on_time_rate || '-' },
  {
    title: '状态',
    key: 'status',
    width: 100,
    render: (row) => h(StatusTag, { type: 'carrier', value: row.status }),
  },
  {
    title: '备注',
    key: 'remark',
    width: 160,
    minWidth: 140,
    ellipsis: { tooltip: true },
    render: (row) => row.remark || '-',
  },
  {
    title: '创建日期',
    key: 'create_time',
    width: 120,
    render: (row) => dateOnly(row.create_time),
  },
  {
    title: '操作',
    key: 'actions',
    width: 245,
    align: 'center',
    fixed: 'right',
    render: (row) =>
      h('div', { class: 'action-buttons' }, [
        h(
          NButton,
          { size: 'small', quaternary: true, type: 'primary', onClick: () => openDetail(row) },
          { default: () => '详情' },
        ),
        can('carriers:edit')
          ? h(
              NButton,
              { size: 'small', quaternary: true, type: 'primary', onClick: () => openForm(row) },
              { default: () => '编辑' },
            )
          : null,
        can('carriers:freight-rules')
          ? h(
              NButton,
              { size: 'small', quaternary: true, type: 'info', onClick: () => openFreightRules(row) },
              { default: () => '计费标准' },
            )
          : null,
        can('carriers:status')
          ? h(
              NButton,
              {
                size: 'small',
                quaternary: true,
                type: row.status === 1 ? 'error' : 'primary',
                onClick: () => openStatusConfirm(row),
              },
              { default: () => (row.status === 1 ? '停用' : '启用') },
            )
          : null,
      ]),
  },
]

// ---------------- 计费标准配置 ----------------
const showFreightRules = ref(false)
const freightRulesCarrier = ref<Carrier | null>(null)
const freightRulesDefault = ref(false)

function openFreightRules(row: Carrier) {
  freightRulesDefault.value = false
  freightRulesCarrier.value = row
  showFreightRules.value = true
}

function openDefaultFreightRules() {
  freightRulesDefault.value = true
  freightRulesCarrier.value = null
  showFreightRules.value = true
}

// ---------------- 详情抽屉 ----------------
const showDetail = ref(false)
const detailLoading = ref(false)
const detailRow = ref<Carrier | null>(null)

async function openDetail(row: Carrier) {
  detailRow.value = row
  showDetail.value = true
  detailLoading.value = true
  try {
    detailRow.value = await getCarrier(row.id)
  } catch (error) {
    message.error(error instanceof Error ? error.message : '详情加载失败')
  } finally {
    detailLoading.value = false
  }
}

// ---------------- 新增 / 编辑弹窗 ----------------
const showForm = ref(false)
const editing = ref<Carrier | null>(null)
const submitting = ref(false)
const formRef = ref<FormInst | null>(null)
const phoneRef = ref<InstanceType<typeof PhoneInput> | null>(null)

const formModel = reactive({
  carrier_name: '',
  external_carrier_id: '',
  contact_person: '',
  contact_phone: '',
  cooperation_routes: '',
  remark: '',
})

const formRules: FormRules = {
  carrier_name: [
    { required: true, message: '请输入承运商名称', trigger: ['input', 'blur'] },
    { message: '承运商名称不能超过 128 字', trigger: ['input', 'blur'], validator: () => formModel.carrier_name.trim().length <= 128 },
  ],
  contact_person: [{ required: true, message: '请输入联系人', trigger: ['input', 'blur'] }],
  contact_phone: [
    { required: true, message: '请输入联系电话', trigger: ['input', 'blur'] },
    {
      message: '请输入有效的联系电话（默认中国 +86，支持手机/座机/400）',
      trigger: ['input', 'blur'],
      validator: () => (formModel.contact_phone ? (phoneRef.value?.isValid() ?? true) : true),
    },
  ],
}

function openForm(row: Carrier | null) {
  editing.value = row
  formModel.carrier_name = row?.carrier_name ?? ''
  formModel.external_carrier_id = row?.external_carrier_id ?? ''
  formModel.contact_person = row?.contact_person ?? ''
  formModel.contact_phone = row?.contact_phone ?? ''
  formModel.cooperation_routes = row?.cooperation_routes ?? ''
  formModel.remark = row?.remark ?? ''
  showForm.value = true
  void nextTick(() => formRef.value?.restoreValidation())
}

async function submitForm() {
  try {
    await formRef.value?.validate()
  } catch {
    return
  }
  const payload: CarrierPayload = {
    carrier_name: formModel.carrier_name.trim(),
    external_carrier_id: formModel.external_carrier_id.trim() || null,
    contact_person: formModel.contact_person.trim(),
    contact_phone: formModel.contact_phone,
    cooperation_routes: formModel.cooperation_routes.trim() || null,
    remark: formModel.remark.trim() || null,
  }
  submitting.value = true
  const created = !editing.value
  try {
    if (editing.value) {
      const env = await updateCarrier(editing.value.id, payload)
      message.success(envSuccessText(env, '承运商信息已保存'))
    } else {
      const env = await createCarrier(payload)
      const code = env.data?.carrier_code
      message.success(
        envSuccessText(
          env,
          code ? `新增承运商成功，编码 ${code}（系统自动生成）` : '新增承运商成功',
        ),
      )
    }
    showForm.value = false
    if (created) await tableRef.value?.reload()
    else await tableRef.value?.refresh()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存失败，请稍后重试')
  } finally {
    submitting.value = false
  }
}

// ---------------- 停用 / 启用确认 ----------------
const showStatusConfirm = ref(false)
const statusTarget = ref<Carrier | null>(null)
const statusSubmitting = ref(false)

function openStatusConfirm(row: Carrier) {
  statusTarget.value = row
  showStatusConfirm.value = true
}

const statusConfirmTitle = computed(() =>
  statusTarget.value?.status === 1 ? '确认停用该承运商？' : '确认启用该承运商？',
)

const statusConfirmContent = computed(() => {
  const row = statusTarget.value
  if (!row) return ''
  if (row.status === 1) {
    return `停用后「${row.carrier_name}」不可再被派单（派单弹窗中将置灰不可选），不影响在途运单。`
  }
  return `启用后「${row.carrier_name}」恢复合作中状态，可正常接收新派单。`
})

async function confirmStatusChange() {
  const row = statusTarget.value
  if (!row) return
  const next: 1 | 0 = row.status === 1 ? 0 : 1
  statusSubmitting.value = true
  try {
    const env = await updateCarrierStatus(row.id, next)
    message.success(
      envSuccessText(
        env,
        next === 0
          ? `「${row.carrier_name}」已停用，不可再被派单`
          : `「${row.carrier_name}」已启用，可正常派单`,
      ),
    )
    showStatusConfirm.value = false
    tableRef.value?.refresh()
  } catch (err) {
    message.error(err instanceof Error ? err.message : '操作失败，请稍后重试')
  } finally {
    statusSubmitting.value = false
  }
}
</script>

<template>
  <div class="stp-page">
    <!-- 筛选栏 -->
    <n-card class="query-card" :bordered="false">
      <QueryBar>
        <QueryField label="承运商名称">
          <n-input v-model:value="filter.carrier_name" clearable placeholder="请输入承运商名称" @keydown.enter="handleSearch" />
        </QueryField>
        <QueryField label="承运商编码">
          <n-input v-model:value="filter.carrier_code" clearable placeholder="如 CAR-001" @keydown.enter="handleSearch" />
        </QueryField>
        <QueryField label="联系人">
          <n-input v-model:value="filter.contact_person" clearable placeholder="请输入联系人" @keydown.enter="handleSearch" />
        </QueryField>
        <QueryField label="状态">
          <n-select v-model:value="filter.status" clearable placeholder="请选择状态" :options="statusOptions" />
        </QueryField>
        <QueryField v-show="filterExpanded" label="第三方承运商ID">
          <n-input
            v-model:value="filter.external_carrier_id"
            clearable
            placeholder="外部系统承运商ID"
            @keydown.enter="handleSearch"
          />
        </QueryField>
        <QueryField v-show="filterExpanded" label="联系电话">
          <n-input v-model:value="filter.contact_phone" clearable placeholder="请输入联系电话" @keydown.enter="handleSearch" />
        </QueryField>
        <template #actions>
          <n-button quaternary class="query-card__toggle" @click="filterExpanded = !filterExpanded">
            {{ filterExpanded ? '收起' : '展开' }}
            <span class="query-card__caret" :class="{ 'is-open': filterExpanded }">▾</span>
          </n-button>
          <n-button @click="handleReset">重置</n-button>
          <n-button type="primary" @click="handleSearch">查询</n-button>
        </template>
      </QueryBar>
    </n-card>

    <!-- 列表 -->
    <n-card class="table-card" :bordered="false">
      <div class="table-toolbar">
        <div class="table-toolbar__actions">
          <n-button v-if="can('carriers:freight-rules')" @click="openDefaultFreightRules">默认计费标准</n-button>
          <n-button v-if="can('carriers:export')" :loading="exporting" @click="handleExport">导出</n-button>
          <n-button v-if="can('carriers:create')" type="primary" @click="openForm(null)">新增承运商</n-button>
        </div>
      </div>
      <PageTable
        ref="tableRef"
        :columns="columns"
        :remote="fetchCarriers"
        :query="applied"
        :scroll-x="1854"
      />
    </n-card>

    <!-- 承运商详情 -->
    <n-drawer
      v-model:show="showDetail"
      :width="'min(860px, 94vw)'"
      placement="right"
    >
      <n-drawer-content title="承运商详情" closable :native-scrollbar="false">
        <n-spin :show="detailLoading">
        <div v-if="detailRow" class="carrier-detail">
          <DetailSection title="基本信息" :column="2">
            <n-descriptions-item label="承运商编码">{{ detailRow.carrier_code }}</n-descriptions-item>
            <n-descriptions-item label="第三方承运商ID">{{ detailRow.external_carrier_id || '-' }}</n-descriptions-item>
            <n-descriptions-item label="承运商名称">{{ detailRow.carrier_name }}</n-descriptions-item>
            <n-descriptions-item label="联系人">{{ detailRow.contact_person }}</n-descriptions-item>
            <n-descriptions-item label="联系电话">{{ formatPhone(detailRow.contact_phone) }}</n-descriptions-item>
            <n-descriptions-item label="合作路线">{{ detailRow.cooperation_routes || '-' }}</n-descriptions-item>
            <n-descriptions-item label="在册司机">{{ detailRow.driver_count ?? 0 }}</n-descriptions-item>
            <n-descriptions-item label="状态">
              <StatusTag type="carrier" :value="detailRow.status" />
            </n-descriptions-item>
            <n-descriptions-item label="备注" :span="2">
              <span class="carrier-detail__remark">{{ detailRow.remark || '-' }}</span>
            </n-descriptions-item>
          </DetailSection>

          <DetailSection title="在途" :column="3">
            <n-descriptions-item label="在途">{{ Number(detailRow.transit_total) || 0 }}</n-descriptions-item>
            <n-descriptions-item label="晚点">{{ Number(detailRow.transit_late) || 0 }}</n-descriptions-item>
            <n-descriptions-item label="超时"><span class="is-over">{{ Number(detailRow.transit_over) || 0 }}</span></n-descriptions-item>
          </DetailSection>

          <DetailSection title="承运商考核" :column="3">
            <n-descriptions-item label="准点">{{ Number(detailRow.arrived_punctual) || 0 }}</n-descriptions-item>
            <n-descriptions-item label="晚点">{{ Number(detailRow.arrived_late) || 0 }}</n-descriptions-item>
            <n-descriptions-item label="超时"><span class="is-over">{{ Number(detailRow.arrived_over) || 0 }}</span></n-descriptions-item>
            <n-descriptions-item label="准点率">{{ detailRow.on_time_rate || '-' }}</n-descriptions-item>
            <n-descriptions-item label="说明" :span="3">本组为累计值，不区分月份（按月考核见报表·承运商月报）；准点率 = 准点 / 已到达；时效为订单全链路履约口径，自任务创建时间起算（含派单与出库等待）：不足 1 分钟算准点，晚 1 分钟到 24 小时算晚点，超过 24 小时算超时；在途的晚点和超时不计入。</n-descriptions-item>
          </DetailSection>

          <DetailSection title="审计信息" :column="2">
            <n-descriptions-item label="创建人">{{ detailRow.create_name || '-' }}</n-descriptions-item>
            <n-descriptions-item label="创建时间">{{ datetime(detailRow.create_time) }}</n-descriptions-item>
            <n-descriptions-item label="更新人">{{ detailRow.update_name || '-' }}</n-descriptions-item>
            <n-descriptions-item label="更新时间">{{ datetime(detailRow.update_time) }}</n-descriptions-item>
          </DetailSection>
        </div>
        </n-spin>
      </n-drawer-content>
    </n-drawer>

    <!-- 新增 / 编辑弹窗 -->
    <n-modal
      v-model:show="showForm"
      preset="card"
      size="huge"
      :bordered="false"
      :title="editing ? '编辑承运商' : '新增承运商'"
      class="form-modal"
      :style="{ width: '600px', maxWidth: '94vw' }"
      :mask-closable="!submitting"
      :closable="!submitting"
    >
      <n-form
        ref="formRef"
        :model="formModel"
        :rules="formRules"
        label-placement="left"
        label-width="100"
        require-mark-placement="left"
      >
        <n-form-item label="承运商编码" path="carrier_code">
          <div class="readonly-field">
            <n-input :value="editing ? editing.carrier_code : '系统自动生成（CAR-XXX）'" disabled />
            <span class="field-tip">编码规则：CAR-三位序列号，系统自动生成，不可修改</span>
          </div>
        </n-form-item>
        <n-form-item label="承运商名称" path="carrier_name">
          <n-input
            v-model:value="formModel.carrier_name"
            :maxlength="128"
            clearable
            :disabled="submitting"
            placeholder="请输入承运商名称"
          />
        </n-form-item>
        <n-form-item label="第三方承运商ID" path="external_carrier_id">
          <div class="readonly-field">
            <n-input
              v-model:value="formModel.external_carrier_id"
              :maxlength="64"
              clearable
              :disabled="submitting"
              placeholder="如 SQ-CAR-001（选填，外部系统承运商ID）"
            />
            <span class="field-tip">外部系统主键，选填且全局唯一；派单/回传可用该ID定位承运商</span>
          </div>
        </n-form-item>
        <n-form-item label="联系人" path="contact_person">
          <n-input
            v-model:value="formModel.contact_person"
            :maxlength="30"
            clearable
            :disabled="submitting"
            placeholder="请输入联系人"
          />
        </n-form-item>
        <n-form-item label="联系电话" path="contact_phone">
          <div class="readonly-field">
            <PhoneInput
              ref="phoneRef"
              v-model="formModel.contact_phone"
              :disabled="submitting"
              placeholder="请输入联系电话"
            />
            <span class="field-tip">默认中国 +86：手机 11 位；座机为区号+8 位号码；400/800 十位，点击国旗可切换国家</span>
          </div>
        </n-form-item>
        <n-form-item label="合作路线" path="cooperation_routes">
          <n-input
            v-model:value="formModel.cooperation_routes"
            :maxlength="512"
            clearable
            :disabled="submitting"
            placeholder="如：合肥—华东、合肥—华南"
          />
        </n-form-item>
        <n-form-item label="备注" path="remark">
          <n-input
            v-model:value="formModel.remark"
            type="textarea"
            :rows="3"
            :maxlength="512"
            show-count
            :disabled="submitting"
            placeholder="选填"
          />
        </n-form-item>
      </n-form>
      <template #footer>
        <div class="modal-footer">
          <n-button type="primary" :loading="submitting" @click="submitForm">
            {{ editing ? '保存' : '新增承运商' }}
          </n-button>
          <n-button :disabled="submitting" @click="showForm = false">取消</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 停用 / 启用确认 -->
    <ConfirmAction
      v-model:show="showStatusConfirm"
      :type="statusTarget && statusTarget.status === 1 ? 'error' : 'default'"
      :title="statusConfirmTitle"
      :content="statusConfirmContent"
      :confirm-text="statusTarget && statusTarget.status === 1 ? '确认停用' : '确认启用'"
      cancel-text="取消"
      :loading="statusSubmitting"
      :auto-close="false"
      @confirm="confirmStatusChange"
    />

    <!-- 承运商计费标准配置 -->
    <FreightRulesModal
      v-model:show="showFreightRules"
      :carrier="freightRulesCarrier"
      :is-default="freightRulesDefault"
    />
  </div>
</template>

<style scoped>
.carrier-detail > :last-child {
  margin-bottom: 0;
}

.carrier-detail__remark {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.is-over {
  color: #d03050;
}

/* 表单只读字段与提示 */
.readonly-field {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.field-tip {
  font-size: 12px;
  color: #999999;
  line-height: 1.5;
}
</style>
