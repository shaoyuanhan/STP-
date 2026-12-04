<script setup lang="ts">
import { computed, h, onMounted, reactive, ref } from 'vue'
import type { CascaderOption, DataTableColumns, FormInst, FormRules, SelectOption } from 'naive-ui'
import { NButton, useMessage } from 'naive-ui'
import PageTable from '@/components/PageTable.vue'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import PhoneInput from '@/components/PhoneInput.vue'
import ConfirmAction from '@/components/ConfirmAction.vue'
import {
  createPickupPoint,
  deletePickupPoint,
  listPickupPointRegions,
  listPickupPoints,
  updatePickupPoint,
} from '@/services/pickupPoints'
import { dateOnly, formatPhone } from '@/utils/format'
import { can } from '@/services/portal'
import type { PickupPoint, PickupPointPayload, PickupPointQuery, RegionOption } from '@/types/api'

interface PageTableHandle {
  reload: () => Promise<void>
  refresh: () => Promise<void>
}

interface RegionEntry {
  province: string
  city: string
  district: string
  cityCode: string
}

const message = useMessage()
const tableRef = ref<PageTableHandle | null>(null)
const filterExpanded = ref(false)
const regionOptions = ref<RegionOption[]>([])
const regionLoading = ref(false)
const regionIndex = ref(new Map<string, RegionEntry>())
const regionCodeByName = ref(new Map<string, string>())

const filter = reactive({
  factory: '',
  point_name: '',
  province: null as string | null,
  city: '',
  contact_name: '',
})

type AppliedQuery = PickupPointQuery & { _t: number }
const applied = ref<AppliedQuery>({ _t: 0 })

const provinceOptions = computed<SelectOption[]>(() =>
  regionOptions.value.map((item) => ({ label: item.label, value: item.label })),
)

function envSuccessText(env: { message?: string | null }, fallback: string): string {
  const text = String(env?.message ?? '').trim()
  return text && text.toLowerCase() !== 'success' ? text : fallback
}

function buildAppliedQuery(): AppliedQuery {
  const trim = (value: string) => value.trim() || undefined
  return {
    factory: trim(filter.factory),
    point_name: trim(filter.point_name),
    province: filter.province ?? undefined,
    city: trim(filter.city),
    contact_name: trim(filter.contact_name),
    _t: Date.now(),
  }
}

function handleSearch() {
  applied.value = buildAppliedQuery()
}

function handleReset() {
  filter.factory = ''
  filter.point_name = ''
  filter.province = null
  filter.city = ''
  filter.contact_name = ''
  applied.value = buildAppliedQuery()
}

async function fetchPickupPoints({ page, pageSize }: { page: number; pageSize: number }) {
  return listPickupPoints({ page, size: pageSize, ...applied.value })
}

const columns: DataTableColumns<PickupPoint> = [
  { title: '工厂名称', key: 'factory', width: 180, ellipsis: { tooltip: true } },
  { title: '提车点名称/仓库', key: 'point_name', width: 200, ellipsis: { tooltip: true } },
  { title: '提车省份', key: 'province', width: 120 },
  { title: '提车城市', key: 'city', width: 120 },
  { title: '提车区/县', key: 'district', width: 120 },
  { title: '城市编码', key: 'city_code', width: 110 },
  { title: '详细地址', key: 'address', width: 280, ellipsis: { tooltip: true } },
  { title: '联系人', key: 'contact_name', width: 100 },
  {
    title: '联系电话',
    key: 'contact_phone',
    width: 150,
    render: (row) => formatPhone(row.contact_phone),
  },
  { title: '备注', key: 'remark', width: 180, ellipsis: { tooltip: true }, render: (row) => row.remark || '—' },
  { title: '创建人', key: 'create_name', width: 100, render: (row) => row.create_name || '—' },
  {
    title: '创建时间',
    key: 'create_time',
    width: 120,
    render: (row) => dateOnly(row.create_time),
  },
  {
    title: '操作',
    key: 'actions',
    width: 140,
    align: 'center',
    fixed: 'right',
    render: (row) => h('div', { class: 'action-buttons' }, [
      can('pickup-points:edit')
        ? h(
            NButton,
            { size: 'small', quaternary: true, type: 'primary', onClick: () => openForm(row) },
            { default: () => '编辑' },
          )
        : null,
      can('pickup-points:delete')
        ? h(
            NButton,
            { size: 'small', quaternary: true, type: 'error', onClick: () => openDeleteConfirm(row) },
            { default: () => '删除' },
          )
        : null,
    ]),
  },
]

const showForm = ref(false)
const editing = ref<PickupPoint | null>(null)
const submitting = ref(false)
const formRef = ref<FormInst | null>(null)
const phoneRef = ref<InstanceType<typeof PhoneInput> | null>(null)
const formModel = reactive({
  factory: '',
  point_name: '',
  region: null as string | null,
  city_code: '',
  address: '',
  contact_name: '',
  contact_phone: '',
  remark: '',
})

const formRules: FormRules = {
  factory: [{ required: true, message: '请输入工厂名称', trigger: ['input', 'blur'] }],
  point_name: [{ required: true, message: '请输入提车点名称/仓库', trigger: ['input', 'blur'] }],
  region: [{
    required: true,
    message: '请选择完整的省、市、区',
    trigger: ['change', 'blur'],
    validator: () => Boolean(formModel.region),
  }],
  address: [{ required: true, message: '请输入详细地址', trigger: ['input', 'blur'] }],
  contact_name: [{ required: true, message: '请输入提车联系人姓名', trigger: ['input', 'blur'] }],
  contact_phone: [
    { required: true, message: '请输入提车联系人电话', trigger: ['input', 'blur'] },
    {
      message: '请输入有效的联系电话（默认中国 +86，支持手机/座机/400）',
      trigger: ['input', 'blur'],
      validator: () => (formModel.contact_phone ? (phoneRef.value?.isValid() ?? true) : true),
    },
  ],
}

const cascaderOptions = computed<CascaderOption[]>(() => regionOptions.value as CascaderOption[])

function regionNameKey(province: string, city: string, district: string): string {
  return `${province}/${city}/${district}`
}

function handleRegionChange(value: string | number | null) {
  const entry = value ? regionIndex.value.get(String(value)) : null
  formModel.city_code = entry?.cityCode ?? ''
}

function openForm(row: PickupPoint | null = null) {
  editing.value = row
  formModel.factory = row?.factory ?? ''
  formModel.point_name = row?.point_name ?? ''
  formModel.region = row ? (regionCodeByName.value.get(regionNameKey(row.province, row.city, row.district)) ?? null) : null
  formModel.city_code = row?.city_code ?? ''
  formModel.address = row?.address ?? ''
  formModel.contact_name = row?.contact_name ?? ''
  formModel.contact_phone = row?.contact_phone ?? ''
  formModel.remark = row?.remark ?? ''
  showForm.value = true
}

const selectedRegionText = computed(() => {
  const entry = formModel.region ? regionIndex.value.get(formModel.region) : null
  if (!entry) return ''
  return `${entry.province} / ${entry.city} / ${entry.district}（城市编码 ${entry.cityCode}）`
})

async function submitForm() {
  try {
    await formRef.value?.validate()
  } catch {
    return
  }
  const entry = formModel.region ? regionIndex.value.get(formModel.region) : null
  if (!entry) {
    message.error('请选择有效的省、市、区')
    return
  }
  const payload: PickupPointPayload = {
    factory: formModel.factory.trim(),
    point_name: formModel.point_name.trim(),
    province: entry.province,
    city: entry.city,
    district: entry.district,
    city_code: entry.cityCode,
    address: formModel.address.trim(),
    contact_name: formModel.contact_name.trim(),
    contact_phone: formModel.contact_phone,
    remark: formModel.remark.trim(),
  }
  submitting.value = true
  try {
    const env = editing.value
      ? await updatePickupPoint(editing.value.id, payload)
      : await createPickupPoint(payload)
    message.success(envSuccessText(env, editing.value ? '发运地点信息已保存' : '新增发运地点成功'))
    showForm.value = false
    await tableRef.value?.refresh()
  } catch (error) {
    message.error(error instanceof Error ? error.message : '保存失败，请稍后重试')
  } finally {
    submitting.value = false
  }
}

const showDeleteConfirm = ref(false)
const deleteTarget = ref<PickupPoint | null>(null)
const deleteSubmitting = ref(false)

function openDeleteConfirm(row: PickupPoint) {
  deleteTarget.value = row
  showDeleteConfirm.value = true
}

async function confirmDelete() {
  const row = deleteTarget.value
  if (!row) return
  deleteSubmitting.value = true
  try {
    const env = await deletePickupPoint(row.id)
    message.success(envSuccessText(env, '发运地点已删除'))
    showDeleteConfirm.value = false
    await tableRef.value?.refresh()
  } catch (error) {
    message.error(error instanceof Error ? error.message : '删除失败，请稍后重试')
  } finally {
    deleteSubmitting.value = false
  }
}

function indexRegions(options: RegionOption[]): { byCode: Map<string, RegionEntry>; byName: Map<string, string> } {
  const byCode = new Map<string, RegionEntry>()
  const byName = new Map<string, string>()
  for (const province of options) {
    for (const city of province.children ?? []) {
      for (const district of city.children ?? []) {
        byCode.set(district.value, {
          province: province.label,
          city: city.label,
          district: district.label,
          cityCode: city.value,
        })
        byName.set(regionNameKey(province.label, city.label, district.label), district.value)
      }
    }
  }
  return { byCode, byName }
}

async function loadRegions() {
  regionLoading.value = true
  try {
    regionOptions.value = await listPickupPointRegions()
    const indexed = indexRegions(regionOptions.value)
    regionIndex.value = indexed.byCode
    regionCodeByName.value = indexed.byName
  } catch (error) {
    message.error(error instanceof Error ? error.message : '行政区划数据加载失败')
  } finally {
    regionLoading.value = false
  }
}

onMounted(loadRegions)
</script>

<template>
  <div class="stp-page">
    <n-card class="query-card" :bordered="false">
      <QueryBar>
        <QueryField label="工厂名称">
          <n-input v-model:value="filter.factory" clearable placeholder="请输入工厂名称" @keydown.enter="handleSearch" />
        </QueryField>
        <QueryField label="提车点/仓库">
          <n-input v-model:value="filter.point_name" clearable placeholder="请输入提车点或仓库名称" @keydown.enter="handleSearch" />
        </QueryField>
        <QueryField v-show="filterExpanded" label="提车省份">
          <n-select
            v-model:value="filter.province"
            clearable
            filterable
            :loading="regionLoading"
            :options="provinceOptions"
            placeholder="请选择省份"
          />
        </QueryField>
        <QueryField v-show="filterExpanded" label="提车城市">
          <n-input v-model:value="filter.city" clearable placeholder="请输入城市" @keydown.enter="handleSearch" />
        </QueryField>
        <QueryField v-show="filterExpanded" label="联系人">
          <n-input v-model:value="filter.contact_name" clearable placeholder="请输入联系人" @keydown.enter="handleSearch" />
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

    <n-card class="table-card" :bordered="false">
      <div class="table-toolbar">
        <span class="table-toolbar__hint">
          维护发运地点（提车点），提车点名称需与 CRM 发运地点保持一致，城市编码用于狮桥提车城市匹配
        </span>
        <div class="table-toolbar__actions">
          <n-button v-if="can('pickup-points:create')" type="primary" @click="openForm()">新增发运地点</n-button>
        </div>
      </div>
      <PageTable
        ref="tableRef"
        :columns="columns"
        :remote="fetchPickupPoints"
        :query="applied"
        :scroll-x="2100"
      />
    </n-card>

    <n-modal
      v-model:show="showForm"
      preset="card"
      size="huge"
      :bordered="false"
      :title="editing ? '编辑发运地点' : '新增发运地点'"
      class="form-modal"
      :style="{ width: '680px', maxWidth: '94vw' }"
      :mask-closable="!submitting"
      :closable="!submitting"
    >
      <n-form
        ref="formRef"
        :model="formModel"
        :rules="formRules"
        label-placement="left"
        label-width="120"
        require-mark-placement="left"
      >
        <n-form-item label="工厂名称" path="factory">
          <n-input
            v-model:value="formModel.factory"
            :maxlength="64"
            clearable
            :disabled="submitting"
            placeholder="请输入工厂名称，例如：江淮重卡合肥工厂"
          />
        </n-form-item>
        <n-form-item label="提车点/仓库" path="point_name">
          <div class="form-field">
            <n-input
              v-model:value="formModel.point_name"
              :maxlength="128"
              clearable
              :disabled="submitting"
              placeholder="例如：合肥-生产库"
            />
            <span class="field-tip">与 CRM 下发的发运地点名称保持一致，用于自动匹配提车信息</span>
          </div>
        </n-form-item>
        <n-form-item label="提车地区" path="region">
          <div class="form-field">
            <n-cascader
              v-model:value="formModel.region"
              :options="cascaderOptions"
              :loading="regionLoading"
              :disabled="submitting"
              clearable
              filterable
              expand-trigger="hover"
              placeholder="请选择省 / 市 / 区"
              @update:value="handleRegionChange"
            />
            <span v-if="selectedRegionText" class="field-tip">{{ selectedRegionText }}</span>
            <span v-else-if="editing?.city_code" class="field-tip">
              原地区：{{ editing.province }} / {{ editing.city }} / {{ editing.district }}（城市编码 {{ editing.city_code }}），请重新选择
            </span>
          </div>
        </n-form-item>
        <n-form-item label="详细地址" path="address">
          <n-input
            v-model:value="formModel.address"
            type="textarea"
            :rows="2"
            :maxlength="255"
            show-count
            :disabled="submitting"
            placeholder="请输入完整省市区、道路、门牌号及仓库导航信息"
          />
        </n-form-item>
        <n-form-item label="提车联系人" path="contact_name">
          <n-input
            v-model:value="formModel.contact_name"
            :maxlength="64"
            clearable
            :disabled="submitting"
            placeholder="请输入提车联系人姓名"
          />
        </n-form-item>
        <n-form-item label="联系人电话" path="contact_phone">
          <div class="form-field">
            <PhoneInput
              ref="phoneRef"
              v-model="formModel.contact_phone"
              :disabled="submitting"
              placeholder="请输入提车联系人电话"
            />
            <span class="field-tip">默认中国 +86，支持手机、座机和 400/800 电话</span>
          </div>
        </n-form-item>
        <n-form-item label="备注">
          <n-input
            v-model:value="formModel.remark"
            type="textarea"
            :rows="2"
            :maxlength="255"
            show-count
            :disabled="submitting"
            placeholder="可填写导航说明或仓库特殊要求"
          />
        </n-form-item>
      </n-form>
      <template #footer>
        <div class="modal-footer">
          <n-button type="primary" :loading="submitting" @click="submitForm">
            {{ editing ? '保存' : '新增发运地点' }}
          </n-button>
          <n-button :disabled="submitting" @click="showForm = false">取消</n-button>
        </div>
      </template>
    </n-modal>

    <ConfirmAction
      v-model:show="showDeleteConfirm"
      type="error"
      title="确认删除该发运地点？"
      :content="deleteTarget ? `删除后「${deleteTarget.point_name}」将不再作为可选发运地点。` : ''"
      confirm-text="确认删除"
      cancel-text="取消"
      :loading="deleteSubmitting"
      :auto-close="false"
      @confirm="confirmDelete"
    />
  </div>
</template>

<style scoped>
.table-toolbar__actions {
  display: flex;
  gap: 8px;
}

.action-buttons {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
}

.form-field {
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
