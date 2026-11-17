<script setup lang="ts">
import { computed, h, onBeforeUnmount, reactive, ref, watch } from 'vue'
import type { AutoCompleteOption, CascaderOption, FormInst, FormRules } from 'naive-ui'
import { useMessage } from 'naive-ui'
import { getShippingTask, listAddressSuggestions, updateTaskRoute } from '@/services/tasks'
import { listPickupPointRegions } from '@/services/pickupPoints'
import DetailSection from '@/components/DetailSection.vue'
import { formatPhone } from '@/utils/format'
import type {
  AddressSuggestion,
  RegionOption,
  ShippingTask,
  ShippingTaskListItem,
  TaskRoutePayload,
  TaskRouteSection,
} from '@/types/api'
import { describeApiError } from './shared'

const props = defineProps<{
  show: boolean
  task: ShippingTaskListItem | null
  section: TaskRouteSection
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'success'): void
  (e: 'conflict'): void
}>()

const message = useMessage()
const formRef = ref<FormInst | null>(null)
const loading = ref(false)
const submitting = ref(false)
const loadError = ref('')
const detailTask = ref<ShippingTask | null>(null)
const regionOptions = ref<RegionOption[]>([])
const regionLoading = ref(false)
const regionLoadError = ref('')
const regionAreaByCode = ref(new Map<string, string>())
const regionCodeByArea = ref(new Map<string, string>())
const addressSuggestions = ref<AddressSuggestion[]>([])
const addressLoading = ref(false)
const addressSearched = ref(false)
const addressError = ref('')
let addressTimer: ReturnType<typeof setTimeout> | undefined
let addressRequestId = 0
let suppressAddressSearch = false
const form = reactive({
  region: null as string | null,
  address: '',
  contact: '',
  phone: '',
})

const isPickup = computed(() => props.section === 'pickup')
const sectionLabel = computed(() => (isPickup.value ? '起点' : '终点'))
const originalArea = computed(() => (
  isPickup.value ? detailTask.value?.pickup_area : detailTask.value?.delivery_area
) || '')
const originalAreaText = computed(() => normalizeArea(originalArea.value).split('|').join(' / '))
const originalAddress = computed(() => (
  isPickup.value
    ? detailTask.value?.pickup_address || detailTask.value?.ship_location || detailTask.value?.storage_location || ''
    : detailTask.value?.delivery_address || ''
))
const originalContact = computed(() => (
  isPickup.value ? detailTask.value?.pickup_contact : detailTask.value?.receiver_name
) || '')
const originalPhone = computed(() => {
  const value = isPickup.value ? detailTask.value?.pickup_phone : detailTask.value?.receiver_phone
  return value ? formatPhone(value, '') : ''
})
const cascaderOptions = computed<CascaderOption[]>(() => regionOptions.value as CascaderOption[])
const addressOptions = computed<AutoCompleteOption[]>(() => addressSuggestions.value.map((suggestion) => ({
  label: suggestion.detail_address,
  value: suggestion.formatted_address,
  suggestion,
})))

const rules = computed<FormRules>(() => ({
  region: [{
    required: true,
    message: '请选择完整的省、市、区',
    trigger: ['change', 'blur'],
    validator: () => Boolean(form.region),
  }],
  address: [{
    required: true,
    message: '请输入详细地址',
    trigger: ['input', 'blur'],
  }],
  contact: [{
    required: true,
    message: `请输入${isPickup.value ? '提车联系人' : '接车联系人'}`,
    validator: () => Boolean(form.contact.trim()),
    trigger: ['input', 'blur'],
  }],
  phone: [{
    required: true,
    message: `请输入${isPickup.value ? '提车联系电话' : '接车人联系电话'}`,
    validator: () => Boolean(form.phone.trim()),
    trigger: ['input', 'blur'],
  }],
}))

function indexRegions(options: RegionOption[]) {
  const byCode = new Map<string, string>()
  const byArea = new Map<string, string>()
  for (const province of options) {
    for (const city of province.children ?? []) {
      for (const district of city.children ?? []) {
        const area = `${province.label}|${city.label}|${district.label}`
        byCode.set(district.value, area)
        byArea.set(area, district.value)
      }
    }
  }
  regionAreaByCode.value = byCode
  regionCodeByArea.value = byArea
}

function normalizeArea(value: string): string {
  return value.split(/[|｜/／>＞、]+/).map((part) => part.trim()).filter(Boolean).join('|')
}

function renderAddressOption(option: AutoCompleteOption) {
  const suggestion = option.suggestion as AddressSuggestion
  return h('div', {
    class: 'route-edit__address-option',
    title: suggestion.formatted_address,
  }, [
    h('div', { class: 'route-edit__address-name' }, suggestion.name),
    h('div', { class: 'route-edit__address-detail' }, suggestion.formatted_address),
  ])
}

function resetAddressSuggestions() {
  addressRequestId += 1
  if (addressTimer) clearTimeout(addressTimer)
  addressTimer = undefined
  addressSuggestions.value = []
  addressLoading.value = false
  addressSearched.value = false
  addressError.value = ''
  suppressAddressSearch = false
}

async function searchAddressSuggestions(keyword: string, requestId: number) {
  if (requestId !== addressRequestId) return
  addressLoading.value = true
  try {
    const list = await listAddressSuggestions(keyword)
    if (requestId !== addressRequestId) return
    addressSuggestions.value = list
    addressSearched.value = true
  } catch {
    if (requestId !== addressRequestId) return
    addressSuggestions.value = []
    addressError.value = '地址联想暂不可用，请手动选择省市区'
    addressSearched.value = true
  } finally {
    if (requestId === addressRequestId) addressLoading.value = false
  }
}

function handleAddressInput(value: string | null) {
  if (suppressAddressSearch) return
  const keyword = String(value ?? '').trim()
  addressRequestId += 1
  const requestId = addressRequestId
  if (addressTimer) clearTimeout(addressTimer)
  addressSuggestions.value = []
  addressSearched.value = false
  addressError.value = ''
  if (keyword.length < 2) {
    addressLoading.value = false
    return
  }
  addressTimer = setTimeout(() => {
    void searchAddressSuggestions(keyword, requestId)
  }, 300)
}

function handleAddressSelect(value: string) {
  const suggestion = addressSuggestions.value.find((item) => item.formatted_address === value)
  if (!suggestion) return
  suppressAddressSearch = true
  addressRequestId += 1
  if (addressTimer) clearTimeout(addressTimer)
  addressLoading.value = false
  addressSearched.value = false
  addressError.value = ''
  form.address = suggestion.detail_address
  form.region = suggestion.adcode
  addressSuggestions.value = []
  setTimeout(() => {
    suppressAddressSearch = false
  }, 0)
}

function getAddressDropdownShow(value: string): boolean {
  return value.trim().length >= 2 && (
    addressLoading.value
    || addressSuggestions.value.length > 0
    || addressSearched.value
    || Boolean(addressError.value)
  )
}

function syncForm() {
  const task = detailTask.value
  if (!task) return
  form.region = originalArea.value
    ? regionCodeByArea.value.get(normalizeArea(originalArea.value)) ?? null
    : null
  form.address = originalAddress.value
  form.contact = originalContact.value
  form.phone = originalPhone.value
}

async function loadRegions() {
  if (regionOptions.value.length || regionLoading.value) return
  regionLoading.value = true
  regionLoadError.value = ''
  try {
    regionOptions.value = await listPickupPointRegions()
    indexRegions(regionOptions.value)
    syncForm()
  } catch (error) {
    regionLoadError.value = describeApiError(error).message
  } finally {
    regionLoading.value = false
  }
}

async function loadDetail() {
  if (!props.task) return
  loading.value = true
  loadError.value = ''
  try {
    const detail = await getShippingTask(props.task.id)
    detailTask.value = detail.task
    syncForm()
  } catch (error) {
    detailTask.value = null
    loadError.value = describeApiError(error).message
  } finally {
    loading.value = false
  }
}

watch(() => [props.show, props.section], ([visible]) => {
  resetAddressSuggestions()
  if (!visible) return
  detailTask.value = null
  form.region = null
  form.address = ''
  form.contact = ''
  form.phone = ''
  formRef.value?.restoreValidation()
  loadRegions()
  loadDetail()
})

onBeforeUnmount(resetAddressSuggestions)

function close() {
  if (!submitting.value) emit('update:show', false)
}

async function submit() {
  if (!props.task || !detailTask.value || submitting.value) return
  try {
    await formRef.value?.validate()
  } catch {
    return
  }
  const area = form.region ? regionAreaByCode.value.get(form.region) : null
  if (!area) {
    message.error('请选择有效的省、市、区')
    return
  }
  const base = {
    version: detailTask.value.version,
    address: form.address.trim(),
    contact: form.contact.trim(),
    phone: form.phone.trim(),
  }
  const payload: TaskRoutePayload = isPickup.value
    ? {
      version: base.version,
      section: 'pickup',
      pickupArea: area,
      pickupAddress: base.address,
      pickupContact: base.contact,
      pickupPhone: base.phone,
    }
    : {
      version: base.version,
      section: 'delivery',
      deliveryArea: area,
      deliveryAddress: base.address,
      receiverName: base.contact,
      receiverPhone: base.phone,
    }
  submitting.value = true
  try {
    await updateTaskRoute(props.task.id, payload)
    message.success(`${sectionLabel.value}保存成功，后续派单将使用最新地址`)
    emit('update:show', false)
    emit('success')
  } catch (error) {
    const described = describeApiError(error)
    message.error(described.message)
    if (described.code === 'D0001') {
      emit('update:show', false)
      emit('conflict')
    }
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <n-modal
    :show="show"
    preset="card"
    :title="`编辑${sectionLabel} · ${task?.task_no ?? ''}`"
    class="form-modal route-edit"
    :style="{ width: '600px', maxWidth: '94vw' }"
    :mask-closable="false"
    :content-style="{ overscrollBehavior: 'contain' }"
    @update:show="(value: boolean) => !value && close()"
  >
    <n-spin :show="loading">
      <n-alert v-if="loadError" type="error" :show-icon="false">
        {{ loadError }}
        <n-button size="tiny" quaternary type="primary" @click="loadDetail">重试</n-button>
      </n-alert>
      <template v-else-if="detailTask">
        <n-alert v-if="regionLoadError" type="error" :show-icon="false" class="route-edit__tip">
          行政区划加载失败：{{ regionLoadError }}
          <n-button size="tiny" quaternary type="primary" @click="loadRegions">重试</n-button>
        </n-alert>
        <n-alert
          v-else-if="!regionLoading && originalArea && !form.region"
          type="warning"
          :show-icon="false"
          class="route-edit__tip"
        >
          原地区「{{ originalAreaText }}」未匹配到行政区划，请重新选择。
        </n-alert>

        <DetailSection title="原单信息" :column="2" :label-style="{ width: '104px' }">
          <n-descriptions-item label="省市区" :span="2">
            {{ originalAreaText || '-' }}
          </n-descriptions-item>
          <n-descriptions-item label="详细地址" :span="2">
            <span class="route-edit__long-text">{{ originalAddress || '-' }}</span>
          </n-descriptions-item>
          <n-descriptions-item :label="isPickup ? '提车联系人' : '接车联系人'">
            {{ originalContact || '-' }}
          </n-descriptions-item>
          <n-descriptions-item label="联系电话">{{ originalPhone || '-' }}</n-descriptions-item>
        </DetailSection>

        <div class="route-edit__form-title">修改后</div>
        <n-form
          ref="formRef"
          :model="form"
          :rules="rules"
          label-placement="left"
          label-width="112"
          require-mark-placement="left"
        >
          <n-form-item :label="isPickup ? '提车省市区' : '交付省市区'" path="region">
            <n-cascader
              v-model:value="form.region"
              :options="cascaderOptions"
              :loading="regionLoading"
              :disabled="submitting"
              clearable
              filterable
              expand-trigger="hover"
              placeholder="请选择省 / 市 / 区…"
            />
          </n-form-item>
          <n-form-item label="详细地址" path="address">
            <n-auto-complete
              v-model:value="form.address"
              :options="addressOptions"
              :loading="addressLoading"
              :disabled="submitting"
              :render-label="renderAddressOption"
              :get-show="getAddressDropdownShow"
              :input-props="{
                name: 'route-address',
                autocomplete: 'off',
                maxlength: 255,
                'aria-label': '详细地址',
              }"
              placeholder="输入详细地址并选择匹配结果…"
              show-empty
              @update:value="handleAddressInput"
              @select="handleAddressSelect"
            >
              <template #empty>
                <span aria-live="polite">
                  {{ addressLoading ? '正在匹配地址…' : addressError || '未匹配到地址，请手动选择省市区' }}
                </span>
              </template>
            </n-auto-complete>
          </n-form-item>
          <n-form-item :label="isPickup ? '提车联系人' : '接车联系人'" path="contact">
            <n-input
              v-model:value="form.contact"
              maxlength="64"
              :placeholder="isPickup ? '请输入提车联系人，如：张三…' : '请输入接车联系人，如：张三…'"
              :input-props="{ name: 'route-contact', autocomplete: 'off' }"
              :disabled="submitting"
            />
          </n-form-item>
          <n-form-item :label="isPickup ? '提车联系电话' : '接车人联系电话'" path="phone">
            <n-input
              v-model:value="form.phone"
              maxlength="25"
              :placeholder="isPickup ? '请输入提车联系电话，如：13800138000…' : '请输入接车人联系电话，如：13800138000…'"
              :input-props="{ name: 'route-phone', type: 'tel', inputmode: 'tel', autocomplete: 'off' }"
              :disabled="submitting"
            />
          </n-form-item>
        </n-form>
      </template>
    </n-spin>
    <template #footer>
      <div class="modal-footer route-edit__footer">
        <n-button type="primary" :loading="submitting" :disabled="loading || !detailTask" @click="submit">
          保存{{ sectionLabel }}
        </n-button>
        <n-button :disabled="submitting" @click="close">取消</n-button>
      </div>
    </template>
  </n-modal>
</template>

<style scoped>
.route-edit__tip {
  margin-bottom: 14px;
}
.route-edit__long-text {
  overflow-wrap: anywhere;
}
.route-edit__form-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 16px;
  color: #2d3033;
  font-size: 14px;
  font-weight: 900;
  line-height: 1.4;
}
.route-edit__form-title::before {
  content: '';
  width: 4px;
  height: 16px;
  border-radius: 2px;
  background: #1890ff;
}
.route-edit :deep(.n-descriptions-item__content) {
  min-width: 0;
  overflow-wrap: anywhere;
}
:global(.route-edit__address-option) {
  width: min(420px, calc(100vw - 100px));
  padding: 3px 0;
}
:global(.route-edit__address-name),
:global(.route-edit__address-detail) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
:global(.route-edit__address-name) {
  color: #2d3033;
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
}
:global(.route-edit__address-detail) {
  color: #8a8f99;
  font-size: 12px;
  line-height: 18px;
}
.route-edit__footer {
  gap: 12px;
}
</style>
