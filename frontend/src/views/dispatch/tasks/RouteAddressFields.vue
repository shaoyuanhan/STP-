<script setup lang="ts">
/**
 * 起终点地址：先选省市区，再填详细地址；高德联想限定在已选省市区内且不反改省市区，未命中时可直接手填。
 * 编辑弹窗保持原来的普通电话输入；新建弹窗用 PhoneInput。
 */
import { computed, h, onBeforeUnmount, ref, watch } from 'vue'
import type { AutoCompleteOption, CascaderOption } from 'naive-ui'
import { listAddressSuggestions } from '@/services/tasks'
import { listEnabledPickupPoints } from '@/services/pickupPoints'
import PhoneInput from '@/components/PhoneInput.vue'
import type { AddressSuggestion, PickupPoint, RegionOption } from '@/types/api'

const emit = defineEmits<{
  (e: 'request-regions'): void
}>()

const props = withDefaults(defineProps<{
  model: {
    region: string | null
    address: string
    contact: string
    phone: string
    factory?: string
  }
  kind: 'pickup' | 'delivery'
  disabled?: boolean
  regionOptions: RegionOption[]
  regionLoading?: boolean
  showPickupPoints?: boolean
  phoneMode?: 'plain' | 'intl'
  /** 先排省市区和联系人，发运地点、工厂放在后面，方便和交付终点对齐 */
  addressFirst?: boolean
  /** 只渲染列出的字段；不传则按原来的整组渲染 */
  fields?: Array<'point' | 'factory' | 'region' | 'address' | 'contact' | 'phone'>
  /** 单独锁定的字段（如 CRM 下发的主数据），其余字段仍可编辑 */
  disabledFields?: Array<'point' | 'factory' | 'region' | 'address' | 'contact' | 'phone'>
}>(), {
  disabled: false,
  regionLoading: false,
  showPickupPoints: false,
  phoneMode: 'plain',
  addressFirst: false,
})

const addressSuggestions = ref<AddressSuggestion[]>([])
const addressLoading = ref(false)
const addressSearched = ref(false)
const addressError = ref('')
const pickupPoints = ref<PickupPoint[]>([])
const pickupPointId = ref<number | null>(null)
const pickupLoading = ref(false)
let addressTimer: ReturnType<typeof setTimeout> | undefined
let addressRequestId = 0
let suppressAddressSearch = false

const isPickup = computed(() => props.kind === 'pickup')
const hasRegion = computed(() => Boolean(props.model.region))
const addressDisabled = computed(() => fieldDisabled('address') || !hasRegion.value)
const addressPlaceholder = computed(() => (
  hasRegion.value
    ? '输入详细地址并选择匹配结果，或直接手填…'
    : (isPickup.value ? '请先选择提车省市区' : '请先选择交付省市区')
))
const extrasFirst = computed(() => isPickup.value && props.showPickupPoints && !props.addressFirst)
const extrasLast = computed(() => isPickup.value && props.showPickupPoints && props.addressFirst)
function showField(name: 'point' | 'factory' | 'region' | 'address' | 'contact' | 'phone') {
  return !props.fields || props.fields.includes(name)
}
function fieldDisabled(name: 'point' | 'factory' | 'region' | 'address' | 'contact' | 'phone') {
  return props.disabled || Boolean(props.disabledFields?.includes(name))
}
function onRegionShow(open: boolean) {
  if (open && !props.regionOptions.length) emit('request-regions')
}
const cascaderOptions = computed<CascaderOption[]>(() => props.regionOptions as CascaderOption[])
const addressOptions = computed<AutoCompleteOption[]>(() => addressSuggestions.value.map((suggestion) => ({
  label: suggestion.detail_address,
  value: suggestion.formatted_address,
  suggestion,
})))
const pointOptions = computed(() => pickupPoints.value.map((point) => ({
  label: point.point_name,
  value: point.id,
})))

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

async function searchAddressSuggestions(keyword: string, city: string, requestId: number) {
  if (requestId !== addressRequestId) return
  addressLoading.value = true
  try {
    const list = await listAddressSuggestions(keyword, { city })
    if (requestId !== addressRequestId) return
    addressSuggestions.value = list
    addressSearched.value = true
  } catch {
    if (requestId !== addressRequestId) return
    addressSuggestions.value = []
    addressError.value = '地址联想暂不可用，请直接手动输入详细地址'
    addressSearched.value = true
  } finally {
    if (requestId === addressRequestId) addressLoading.value = false
  }
}

function resetAddressSearch() {
  addressRequestId += 1
  if (addressTimer) clearTimeout(addressTimer)
  addressLoading.value = false
  addressSuggestions.value = []
  addressSearched.value = false
  addressError.value = ''
}

function handleRegionChange(value: string | null) {
  const prevRegion = props.model.region
  props.model.region = value
  resetAddressSearch()
  if (prevRegion && value !== prevRegion) {
    props.model.address = ''
    if (isPickup.value) pickupPointId.value = null
  }
}

function handleAddressInput(value: string | null) {
  if (suppressAddressSearch) return
  const keyword = String(value ?? '').trim()
  const city = String(props.model.region ?? '').trim()
  resetAddressSearch()
  if (!city || keyword.length < 2) return
  const requestId = addressRequestId
  addressTimer = setTimeout(() => {
    void searchAddressSuggestions(keyword, city, requestId)
  }, 300)
}

const TRAILING_MODIFIER_RE = /(?:[(（][^()（）]*(?:步行|距离?|约?\d+(?:\.\d+)?\s*(?:米|m)|[东南西北][侧方向角面边])[^()（）]*[)）]|(?:交叉口|路口)?(?:正|偏)?(?:东南|东北|西南|西北|东|西|南|北)(?:方向|侧|面|角|边)?(?:约|大概)?\d+(?:\.\d+)?\s*(?:米|m)(?:左右|上下|处|以内)?|(?:往|向|朝)[东南西北](?:走)?|路[东南西北]|[东南西北][侧面]|附近|旁边|对面)+$/i

function extractTrailingModifier(raw: string): string {
  const match = raw.trim().match(TRAILING_MODIFIER_RE)
  return match ? match[0].trim() : ''
}

function handleAddressSelect(value: string) {
  const suggestion = addressSuggestions.value.find((item) => item.formatted_address === value)
  if (!suggestion) return
  const suffix = extractTrailingModifier(props.model.address)
  suppressAddressSearch = true
  addressRequestId += 1
  if (addressTimer) clearTimeout(addressTimer)
  addressLoading.value = false
  addressSearched.value = false
  addressError.value = ''
  props.model.address = suffix && !suggestion.detail_address.endsWith(suffix)
    ? `${suggestion.detail_address}${suffix}`
    : suggestion.detail_address
  addressSuggestions.value = []
  setTimeout(() => {
    suppressAddressSearch = false
  }, 0)
}

function getAddressDropdownShow(value: string): boolean {
  return hasRegion.value && value.trim().length >= 2 && (
    addressLoading.value
    || addressSuggestions.value.length > 0
    || addressSearched.value
    || Boolean(addressError.value)
  )
}

function districtCode(point: PickupPoint): string | null {
  if (point.city_code) {
    for (const province of props.regionOptions) {
      for (const city of province.children ?? []) {
        for (const district of city.children ?? []) {
          if (district.value === point.city_code) return district.value
        }
      }
    }
  }
  for (const province of props.regionOptions) {
    if (point.province && province.label !== point.province) continue
    for (const city of province.children ?? []) {
      if (point.city && city.label !== point.city) continue
      for (const district of city.children ?? []) {
        if (!point.district || district.label === point.district) return district.value
      }
    }
  }
  return null
}

async function loadPickupPoints() {
  if (!props.showPickupPoints || pickupPoints.value.length || pickupLoading.value) return
  pickupLoading.value = true
  try {
    pickupPoints.value = await listEnabledPickupPoints()
  } catch {
    pickupPoints.value = []
  } finally {
    pickupLoading.value = false
  }
}

function applyPickupPoint(id: number | null) {
  pickupPointId.value = id
  if (!id) return
  if (!props.regionOptions.length) emit('request-regions')
  const point = pickupPoints.value.find((item) => item.id === id)
  if (!point) return
  props.model.factory = point.factory
  props.model.region = districtCode(point)
  props.model.address = point.address
  props.model.contact = point.contact_name
  props.model.phone = point.contact_phone
}

watch(
  () => [props.model.region, props.model.address],
  ([region, address]) => {
    if (!region && !String(address ?? '').trim()) {
      pickupPointId.value = null
      addressSuggestions.value = []
      addressSearched.value = false
      addressError.value = ''
    }
  },
)

watch(
  () => props.regionOptions,
  (options) => {
    if (!options.length || !pickupPointId.value || props.model.region) return
    const point = pickupPoints.value.find((item) => item.id === pickupPointId.value)
    if (point) props.model.region = districtCode(point)
  },
)

loadPickupPoints()

onBeforeUnmount(() => {
  addressRequestId += 1
  if (addressTimer) clearTimeout(addressTimer)
})
</script>

<template>
  <n-form-item v-if="showField('point') && extrasFirst" label="发运地点">
    <n-select
      :value="pickupPointId"
      :options="pointOptions"
      :loading="pickupLoading"
      :disabled="fieldDisabled('point')"
      clearable
      filterable
      placeholder="从发运地点快速带入（可选）"
      @update:value="applyPickupPoint"
    />
  </n-form-item>
  <n-form-item v-if="showField('factory') && extrasFirst && !fields?.includes('factory')" label="工厂" path="factory">
    <n-input
      v-model:value="model.factory"
      maxlength="128"
      :disabled="fieldDisabled('factory')"
      placeholder="可选，发运地点会自动带入"
    />
  </n-form-item>
  <n-form-item v-if="showField('region')" :label="isPickup ? '提车省市区' : '交付省市区'" path="region">
    <n-cascader
      :value="model.region"
      :options="cascaderOptions"
      :loading="regionLoading"
      :disabled="fieldDisabled('region')"
      clearable
      filterable
      expand-trigger="hover"
      placeholder="请选择省 / 市 / 区…"
      @update:value="handleRegionChange"
      @update:show="onRegionShow"
    />
  </n-form-item>
  <n-form-item v-if="showField('address')" label="详细地址" path="address">
    <n-auto-complete
      v-model:value="model.address"
      :options="addressOptions"
      :loading="addressLoading"
      :disabled="addressDisabled"
      :render-label="renderAddressOption"
      :get-show="getAddressDropdownShow"
      :input-props="{
        name: 'route-address',
        autocomplete: 'off',
        maxlength: 255,
        'aria-label': '详细地址',
      }"
      :placeholder="addressPlaceholder"
      show-empty
      @update:value="handleAddressInput"
      @select="handleAddressSelect"
    >
      <template #empty>
        <span aria-live="polite">
          {{ addressLoading ? '正在匹配地址…' : addressError || '未在所选省市区内匹配到地址，可直接手动输入' }}
        </span>
      </template>
    </n-auto-complete>
  </n-form-item>
  <n-form-item v-if="showField('contact')" :label="isPickup ? '提车联系人' : '接车联系人'" path="contact">
    <n-input
      v-model:value="model.contact"
      maxlength="64"
      :placeholder="isPickup ? '请输入提车联系人，如：张三…' : '请输入接车联系人，如：张三…'"
      :input-props="{ name: 'route-contact', autocomplete: 'off' }"
      :disabled="fieldDisabled('contact')"
    />
  </n-form-item>
  <n-form-item v-if="showField('phone')" :label="isPickup ? '提车联系电话' : '接车人联系电话'" path="phone">
    <PhoneInput
      v-if="phoneMode === 'intl'"
      v-model="model.phone"
      :disabled="fieldDisabled('phone')"
      :placeholder="isPickup ? '请输入提车联系电话' : '请输入接车人联系电话'"
    />
    <n-input
      v-else
      v-model:value="model.phone"
      maxlength="25"
      :placeholder="isPickup ? '请输入提车联系电话，如：13800138000…' : '请输入接车人联系电话，如：13800138000…'"
      :input-props="{ name: 'route-phone', type: 'tel', inputmode: 'tel', autocomplete: 'off' }"
      :disabled="fieldDisabled('phone')"
    />
  </n-form-item>
  <n-form-item v-if="showField('point') && extrasLast" label="发运地点">
    <n-select
      :value="pickupPointId"
      :options="pointOptions"
      :loading="pickupLoading"
      :disabled="fieldDisabled('point')"
      clearable
      filterable
      placeholder="从发运地点快速带入（可选）"
      @update:value="applyPickupPoint"
    />
  </n-form-item>
  <n-form-item v-if="showField('factory') && isPickup && fields?.includes('factory')" label="工厂" path="factory">
    <n-input
      v-model:value="model.factory"
      maxlength="128"
      :disabled="fieldDisabled('factory')"
      placeholder="可选，发运地点会自动带入"
    />
  </n-form-item>
  <n-form-item v-if="showField('factory') && extrasLast && !fields?.includes('factory')" label="工厂" path="factory">
    <n-input
      v-model:value="model.factory"
      maxlength="128"
      :disabled="fieldDisabled('factory')"
      placeholder="可选，发运地点会自动带入"
    />
  </n-form-item>
</template>

<style>
.route-edit__address-option {
  width: min(420px, calc(100vw - 100px));
  padding: 3px 0;
}
.route-edit__address-name,
.route-edit__address-detail {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.route-edit__address-name {
  color: #2d3033;
  font-weight: 600;
}
.route-edit__address-detail {
  color: #8a9099;
  font-size: 12px;
}
</style>
