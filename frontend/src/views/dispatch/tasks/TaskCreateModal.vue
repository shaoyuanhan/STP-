<script setup lang="ts">
/**
 * 手工创建发运任务。一车一单，建单时只读查 WMS 库存。
 */
import { computed, h, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { DataTableColumns, FormInst, FormRules } from 'naive-ui'
import { NButton, NCheckbox, NForm, NFormItem, NInput, NTooltip, useMessage } from 'naive-ui'
import { checkWmsStock, createShippingTasks } from '@/services/tasks'
import { listPickupPointRegions } from '@/services/pickupPoints'
import { previewRouteKm } from '@/lib/amapRoute'
import PhoneInput from '@/components/PhoneInput.vue'
import RouteAddressFields from './RouteAddressFields.vue'
import { describeApiError } from './shared'
import type { RegionOption } from '@/types/api'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'success'): void
}>()

interface VehicleRow {
  key: number
  vin: string
  vehicleModel: string
  engineConfig: string
  cabinType: string
  planFreight: string
  mileage: string
  mileageStatus: '' | 'loading' | 'ready' | 'failed'
  mileageToken: number
  ownOrigin: boolean
  region: string | null
  address: string
  contact: string
  phone: string
  factory: string
  storageLocation: string
  stockStatus: '' | 'IN_STOCK' | 'NO_STOCK'
  stockText: string
}

const message = useMessage()
const businessRef = ref<FormInst | null>(null)
const pickupRef = ref<FormInst | null>(null)
const deliveryRef = ref<FormInst | null>(null)
const submitting = ref(false)
const checking = ref(false)
const regionOptions = ref<RegionOption[]>([])
const regionLoading = ref(false)
let rowKey = 1

const business = reactive({
  customerName: '',
  region: '',
  salesPerson: '',
  salesPhone: '',
  expectedPickup: null as string | null,
  remark: '',
})
const pickup = reactive({
  region: null as string | null,
  address: '',
  contact: '',
  phone: '',
  factory: '',
  storageLocation: '',
})
const delivery = reactive({
  region: null as string | null,
  address: '',
  contact: '',
  phone: '',
})
const vehicles = ref<VehicleRow[]>([blankVehicle()])

const businessRules: FormRules = {
  customerName: [{ required: true, message: '请输入客户名称', trigger: ['input', 'blur'] }],
}
const addressRules: FormRules = {
  region: [{
    required: true,
    message: '请选择完整的省、市、区',
    trigger: ['change', 'blur'],
    validator: (_rule, value) => Boolean(value),
  }],
  address: [{ required: true, message: '请输入详细地址', trigger: ['input', 'blur'] }],
  contact: [{ required: true, message: '请输入联系人', trigger: ['input', 'blur'] }],
  phone: [{ required: true, message: '请输入联系电话', trigger: ['input', 'blur'] }],
}

const canSubmit = computed(() => vehicles.value.length > 0 && vehicles.value.length <= 200)

function blankVehicle(): VehicleRow {
  rowKey += 1
  return {
    key: rowKey,
    vin: '',
    vehicleModel: '',
    engineConfig: '',
    cabinType: '',
    planFreight: '',
    mileage: '',
    mileageStatus: '',
    mileageToken: 0,
    ownOrigin: false,
    region: null,
    address: '',
    contact: '',
    phone: '',
    factory: '',
    storageLocation: '',
    stockStatus: '',
    stockText: '',
  }
}

function reset() {
  business.customerName = ''
  business.region = ''
  business.salesPerson = ''
  business.salesPhone = ''
  business.expectedPickup = null
  business.remark = ''
  pickup.region = null
  pickup.address = ''
  pickup.contact = ''
  pickup.phone = ''
  pickup.factory = ''
  pickup.storageLocation = ''
  delivery.region = null
  delivery.address = ''
  delivery.contact = ''
  delivery.phone = ''
  vehicles.value = [blankVehicle()]
  businessRef.value?.restoreValidation()
  pickupRef.value?.restoreValidation()
  deliveryRef.value?.restoreValidation()
}

let regionRequest = 0
async function loadRegions() {
  if (regionOptions.value.length) return
  const requestId = ++regionRequest
  regionLoading.value = true
  try {
    const options = await listPickupPointRegions()
    if (requestId !== regionRequest) return
    regionOptions.value = Array.isArray(options) ? options : []
  } catch (error) {
    if (requestId !== regionRequest) return
    message.error(describeApiError(error).message)
  } finally {
    if (requestId === regionRequest) regionLoading.value = false
  }
}

function areaText(code: string | null): string {
  if (!code) return ''
  for (const province of regionOptions.value) {
    for (const city of province.children ?? []) {
      for (const district of city.children ?? []) {
        if (district.value === code) return `${province.label}|${city.label}|${district.label}`
      }
    }
  }
  return ''
}

const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/

async function checkRows(rows: VehicleRow[]) {
  const ready = rows.filter((row) => VIN_RE.test(row.vin))
  if (!ready.length) return
  checking.value = true
  try {
    const result = await checkWmsStock(ready.map((row) => row.vin))
    const byVin = new Map((result.data?.list ?? []).map((item) => [item.vin, item]))
    for (const row of ready) {
      const stock = byVin.get(row.vin)
      if (!stock) continue
      row.stockStatus = stock.stockStatus
      row.stockText = ''
    }
  } catch (error) {
    message.error(describeApiError(error).message)
  } finally {
    checking.value = false
  }
}

function onVinInput(row: VehicleRow, value: string) {
  row.vin = value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 17)
  row.stockStatus = ''
  row.stockText = ''
  if (row.vin.length === 17 && !VIN_RE.test(row.vin)) {
    row.stockText = 'VIN 格式无效：不可包含字母 I、O、Q'
  }
}

function routeAddress(area: string, detail: string): string {
  const region = area.replace(/[|｜/／>＞、]+/g, '').trim()
  const address = detail.trim()
  if (!region || !address) return ''
  if (address.startsWith(region)) return address
  return `${region}${address}`
}

function originAddress(row: VehicleRow): string {
  const ownDetail = row.address.trim()
  if (row.ownOrigin) {
    if (row.region && ownDetail) return routeAddress(areaText(row.region), ownDetail)
    if (!row.region && !ownDetail) return routeAddress(areaText(pickup.region), pickup.address)
    return ''
  }
  return routeAddress(areaText(pickup.region), pickup.address)
}

function destinationAddress(): string {
  return routeAddress(areaText(delivery.region), delivery.address)
}

let mileageTimer: number | undefined

async function fillMileage(row: VehicleRow) {
  const origin = originAddress(row)
  const destination = destinationAddress()
  const token = row.mileageToken + 1
  row.mileageToken = token
  if (!origin || !destination) {
    row.mileage = ''
    row.mileageStatus = ''
    return
  }
  row.mileageStatus = 'loading'
  const km = await previewRouteKm(origin, destination)
  if (row.mileageToken !== token) return
  if (km == null) {
    row.mileageStatus = 'failed'
    return
  }
  row.mileage = String(km)
  row.mileageStatus = 'ready'
}

async function fillAllMileages() {
  const destination = destinationAddress()
  const groups = new Map<string, { origin: string; items: Array<{ row: VehicleRow; token: number }> }>()
  for (const row of vehicles.value) {
    const origin = originAddress(row)
    const token = row.mileageToken + 1
    row.mileageToken = token
    if (!origin || !destination) {
      row.mileage = ''
      row.mileageStatus = ''
      continue
    }
    row.mileageStatus = 'loading'
    const key = `${origin}||${destination}`
    const group = groups.get(key)
    if (group) group.items.push({ row, token })
    else groups.set(key, { origin, items: [{ row, token }] })
  }
  await Promise.all(
    Array.from(groups.values()).map(async ({ origin, items }) => {
      const km = await previewRouteKm(origin, destination)
      for (const { row, token } of items) {
        if (row.mileageToken !== token) continue
        if (km == null) {
          row.mileageStatus = 'failed'
          continue
        }
        row.mileage = String(km)
        row.mileageStatus = 'ready'
      }
    }),
  )
}

function scheduleMileage(delay = 600) {
  window.clearTimeout(mileageTimer)
  mileageTimer = window.setTimeout(() => {
    void fillAllMileages()
  }, delay)
}

function recalculateMileage(row: VehicleRow) {
  row.mileage = ''
  void fillMileage(row)
}

function mileageHint(row: VehicleRow): string {
  if (row.mileageStatus === 'loading') return '正在按导航测算…'
  if (row.mileageStatus === 'failed') return '预览测算失败，可点重算'
  if (row.mileageStatus === 'ready') return '系统按起终点导航自动测算'
  return '填写起终点后自动测算'
}

function addVehicle() {
  if (vehicles.value.length >= 200) {
    message.warning('最多 200 台车')
    return
  }
  vehicles.value.push(blankVehicle())
  scheduleMileage(100)
}

function removeVehicle(key: number) {
  if (vehicles.value.length === 1) return
  vehicles.value = vehicles.value.filter((row) => row.key !== key)
}

function firstFormMessage(error: unknown): string {
  const list = Array.isArray(error) ? error.flat(2) : [error]
  for (const item of list) {
    if (item && typeof item === 'object' && 'message' in item && item.message) return String(item.message)
  }
  return '请先补全必填项'
}

async function submit() {
  try {
    await Promise.all([
      businessRef.value?.validate(),
      pickupRef.value?.validate(),
      deliveryRef.value?.validate(),
    ])
  } catch (error) {
    message.warning(firstFormMessage(error))
    return
  }
  if (business.remark.trim().length > 500) {
    message.warning('备注不能超过 500 字')
    return
  }
  const vins = vehicles.value.map((row) => row.vin)
  if (vins.some((vin) => !VIN_RE.test(vin))) {
    message.warning('每台车的 VIN 须为 17 位有效车架号（不含字母 I、O、Q）')
    return
  }
  if (new Set(vins).size !== vins.length) {
    message.warning('本次 VIN 不能重复')
    return
  }
  if (vehicles.value.some((row) => row.ownOrigin && Boolean(row.region) !== Boolean(row.address.trim()))) {
    message.warning('单独起点的提车省市区与详细地址需同时填写')
    return
  }
  submitting.value = true
  try {
    const result = await createShippingTasks({
      customerName: business.customerName.trim(),
      region: business.region.trim() || undefined,
      salesPerson: business.salesPerson.trim() || undefined,
      salesPhone: business.salesPhone.trim() || undefined,
      customerExpectedPickupTime: business.expectedPickup || undefined,
      remark: business.remark.trim() || undefined,
      pickup: {
        factory: pickup.factory.trim() || undefined,
        storageLocation: pickup.storageLocation.trim() || undefined,
        area: areaText(pickup.region),
        address: pickup.address.trim(),
        contact: pickup.contact.trim(),
        phone: pickup.phone.trim(),
      },
      delivery: {
        area: areaText(delivery.region),
        address: delivery.address.trim(),
        contact: delivery.contact.trim(),
        phone: delivery.phone.trim(),
      },
      vehicles: vehicles.value.map((row) => ({
        vin: row.vin,
        vehicleModel: row.vehicleModel.trim() || undefined,
        engineConfig: row.engineConfig.trim() || undefined,
        cabinType: row.cabinType.trim() || undefined,
        planFreight: row.planFreight === '' ? undefined : Number(row.planFreight),
        pickup: row.ownOrigin ? {
          area: areaText(row.region) || undefined,
          address: row.address.trim() || undefined,
          contact: row.contact.trim() || undefined,
          phone: row.phone.trim() || undefined,
          factory: row.factory.trim() || undefined,
          storageLocation: row.storageLocation.trim() || undefined,
        } : undefined,
      })),
    })
    message.success(result.message || '发运任务已创建')
    emit('success')
    emit('update:show', false)
  } catch (error) {
    message.error(describeApiError(error).message)
  } finally {
    submitting.value = false
  }
}

function close() {
  if (!submitting.value) emit('update:show', false)
}

watch(() => props.show, (visible) => {
  if (!visible) return
  reset()
  void loadRegions()
})

onMounted(() => {
  if (props.show) void loadRegions()
})

watch(
  () => [
    String(regionOptions.value.length),
    pickup.region,
    pickup.address,
    delivery.region,
    delivery.address,
    vehicles.value.map((row) => [row.key, row.ownOrigin, row.region, row.address].join(':')).join('|'),
  ].join('||'),
  () => scheduleMileage(),
)

function vehicleRowKey(row: VehicleRow) {
  return row.key
}

const expandedKeys = computed(() => vehicles.value.filter((row) => row.ownOrigin).map((row) => row.key))

function renderOrigin(row: VehicleRow, regions: RegionOption[]) {
  return h(
    NForm,
    {
      class: 'task-create__form task-create__origin-form',
      model: row,
      labelPlacement: 'left',
      labelWidth: 108,
      showFeedback: false,
    },
    {
      default: () => h('div', { class: 'task-create__origin' }, [
        h(RouteAddressFields, {
          model: row,
          kind: 'pickup',
          disabled: submitting.value,
          regionOptions: regions,
          regionLoading: regionLoading.value,
          showPickupPoints: true,
          fields: ['point', 'region', 'address', 'contact', 'phone', 'factory'],
          phoneMode: 'intl',
          onRequestRegions: loadRegions,
        }),
        h(
          NFormItem,
          { label: '存放地点' },
          {
            default: () => h(NInput, {
              value: row.storageLocation,
              maxlength: 128,
              disabled: submitting.value,
              placeholder: '可空',
              onUpdateValue: (value: string) => { row.storageLocation = value },
            }),
          },
        ),
      ]),
    },
  )
}

const vehicleColumns = computed<DataTableColumns<VehicleRow>>(() => {
  const regions = regionOptions.value
  return [
  {
    type: 'expand',
    width: 0,
    expandable: (row) => row.ownOrigin,
    renderExpand: (row) => renderOrigin(row, regions),
  },
  {
    title: '序号',
    key: 'index',
    width: 64,
    align: 'center',
    render: (_row, index) => String(index + 1),
  },
  {
    title: 'VIN',
    key: 'vin',
    width: 168,
    render: (row) => h('div', { class: 'task-create__cell' }, [
      h(NInput, {
        value: row.vin,
        maxlength: 17,
        placeholder: 'VIN',
        onUpdateValue: (value: string) => onVinInput(row, value),
      }),
      row.stockText
        ? h('div', { class: 'task-create__stock' }, row.stockText)
        : null,
    ]),
  },
  {
    title: '车型',
    key: 'vehicleModel',
    width: 140,
    render: (row) => h(NInput, {
      value: row.vehicleModel,
      maxlength: 64,
      placeholder: '车型',
      onUpdateValue: (value: string) => { row.vehicleModel = value },
    }),
  },
  {
    title: '发动机配置',
    key: 'engineConfig',
    width: 160,
    render: (row) => h(NInput, {
      value: row.engineConfig,
      maxlength: 64,
      placeholder: '发动机配置',
      onUpdateValue: (value: string) => { row.engineConfig = value },
    }),
  },
  {
    title: '驾驶室',
    key: 'cabinType',
    width: 120,
    render: (row) => h(NInput, {
      value: row.cabinType,
      maxlength: 32,
      placeholder: '驾驶室',
      onUpdateValue: (value: string) => { row.cabinType = value },
    }),
  },
  {
    title: '计划运费',
    key: 'planFreight',
    width: 92,
    render: (row) => h(NInput, {
      value: row.planFreight,
      placeholder: '元',
      onUpdateValue: (value: string) => { row.planFreight = value },
    }),
  },
  {
    title: '预计里程',
    key: 'mileage',
    width: 112,
    render: (row) => h('div', { class: 'task-create__fill' }, [
      h(NTooltip, { trigger: 'hover' }, {
        trigger: () => h(NInput, {
          value: row.mileage ? `${row.mileage} km` : '',
          disabled: true,
          placeholder: row.mileageStatus === 'loading' ? '测算中…' : '自动测算',
        }),
        default: () => mileageHint(row),
      }),
    ]),
  },
  {
    title: '操作',
    key: 'actions',
    width: 220,
    render: (row) => h('div', { class: 'action-buttons' }, [
      h(NButton, {
        text: true,
        type: 'primary',
        loading: row.mileageStatus === 'loading',
        onClick: () => recalculateMileage(row),
      }, { default: () => '重算' }),
      h(NCheckbox, {
        checked: row.ownOrigin,
        'onUpdate:checked': (value: boolean) => { row.ownOrigin = value },
      }, { default: () => '单独起点' }),
      vehicles.value.length > 1
        ? h(NButton, {
          text: true,
          type: 'error',
          onClick: () => removeVehicle(row.key),
        }, { default: () => '删除' })
        : null,
    ]),
  },
  ]
})

onBeforeUnmount(() => {
  submitting.value = false
  window.clearTimeout(mileageTimer)
})
</script>

<template>
  <div v-show="show" class="task-create">
    <header class="task-create__header">
      <h2 class="stp-page__title">新建发运任务</h2>
      <p class="task-create__sub">一次提交多台车，共用一个交付终点。每台车可以单独起点，预计里程由系统按起终点导航距离自动测算。</p>
    </header>

    <n-card :bordered="false" class="page-card task-create__card">
      <section class="task-create__section">
        <div class="task-create__section-head">
          <span class="task-create__section-bar" />
          <h3>基础与商务</h3>
        </div>
        <n-form
          ref="businessRef"
          class="task-create__form"
          :model="business"
          :rules="businessRules"
          label-placement="left"
          label-width="108"
          require-mark-placement="left"
          :show-feedback="false"
        >
          <div class="task-create__pairs">
            <n-form-item label="客户名称" path="customerName">
              <n-input v-model:value="business.customerName" maxlength="128" placeholder="请输入客户名称" />
            </n-form-item>
            <n-form-item label="大区">
              <n-input v-model:value="business.region" maxlength="64" placeholder="可选" />
            </n-form-item>
            <n-form-item label="销售人员">
              <n-input v-model:value="business.salesPerson" maxlength="64" placeholder="可选" />
            </n-form-item>
            <n-form-item label="销售电话">
              <PhoneInput v-model="business.salesPhone" :disabled="submitting" placeholder="可选" />
            </n-form-item>
            <n-form-item label="预计提车时间">
              <n-date-picker
                v-model:formatted-value="business.expectedPickup"
                type="datetime"
                value-format="yyyy-MM-dd HH:mm:ss"
                clearable
                style="width: 100%"
              />
            </n-form-item>
            <n-form-item label="备注">
              <n-input
                v-model:value="business.remark"
                type="textarea"
                :autosize="{ minRows: 1, maxRows: 3 }"
                maxlength="500"
                show-count
                placeholder="不超过 500 字"
              />
            </n-form-item>
          </div>
        </n-form>
      </section>

      <section class="task-create__section">
        <div class="task-create__address-board">
          <div>
            <div class="task-create__section-head">
              <span class="task-create__section-bar" />
              <h3>提车起点</h3>
            </div>
            <n-form
              ref="pickupRef"
              class="task-create__form"
              :model="pickup"
              :rules="addressRules"
              label-placement="left"
              label-width="120"
              require-mark-placement="left"
              :show-feedback="false"
            >
              <RouteAddressFields
                :model="pickup"
                kind="pickup"
                :disabled="submitting"
                :region-options="regionOptions"
                :region-loading="regionLoading"
                show-pickup-points
                :fields="['point', 'region', 'address', 'contact', 'phone', 'factory']"
                phone-mode="intl"
                @request-regions="loadRegions"
              />
            </n-form>
          </div>
          <div>
            <div class="task-create__section-head">
              <span class="task-create__section-bar" />
              <h3>交付终点</h3>
            </div>
            <n-form
              ref="deliveryRef"
              class="task-create__form"
              :model="delivery"
              :rules="addressRules"
              label-placement="left"
              label-width="120"
              require-mark-placement="left"
              :show-feedback="false"
            >
              <RouteAddressFields
                :model="delivery"
                kind="delivery"
                :disabled="submitting"
                :region-options="regionOptions"
                :region-loading="regionLoading"
                phone-mode="intl"
                @request-regions="loadRegions"
              />
            </n-form>
            <div class="task-create__storage">
              <span>存放地点</span>
              <n-input v-model:value="pickup.storageLocation" maxlength="128" placeholder="可选，不填则用 WMS 返回的存放地点" />
            </div>
          </div>
        </div>
      </section>

      <section class="task-create__section">
        <div class="task-create__section-head">
          <span class="task-create__section-bar" />
          <h3>车辆明细</h3>
          <span class="task-create__section-note">预计里程由系统按每台车的起点到交付终点自动测算</span>
          <div class="task-create__section-extra">
            <n-button size="small" :loading="checking" @click="checkRows(vehicles)">批量重查库存</n-button>
            <n-button size="small" type="primary" ghost :disabled="!canSubmit" @click="addVehicle">添加车辆</n-button>
          </div>
        </div>
        <n-data-table
          class="task-create__table"
          size="small"
          :columns="vehicleColumns"
          :data="vehicles"
          :row-key="vehicleRowKey"
          :expanded-row-keys="expandedKeys"
          :bordered="false"
          :single-line="false"
        />
      </section>
    </n-card>

    <div class="task-create__footer">
      <n-button type="primary" :loading="submitting" @click="submit">创建</n-button>
      <n-button :disabled="submitting" @click="close">取消</n-button>
    </div>
  </div>
</template>

<style scoped>
.task-create {
  display: flex;
  flex-direction: column;
  min-height: calc(100vh - 140px);
}
.task-create__header {
  margin-bottom: 10px;
}
.task-create__sub {
  margin: 4px 0 0;
  color: #666666;
  font-size: 13px;
  line-height: 1.5;
}
.task-create__card {
  flex: none;
}
.task-create__section-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 24px;
  margin-bottom: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid #eeeeee;
}
.task-create__section:first-child > .task-create__section-head {
  margin-top: 0;
}
.task-create__section-head h3 {
  margin: 0;
  color: #2d3033;
  font-size: 14px;
  font-weight: 900;
  line-height: 1.4;
}
.task-create__section-bar {
  flex: none;
  width: 4px;
  height: 16px;
  border-radius: 2px;
  background: #1890ff;
}
.task-create__section-note {
  color: #666666;
  font-size: 13px;
  line-height: 1.4;
}
.task-create__section-extra {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
.task-create__pairs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: 32px;
}
.task-create__address-board {
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: 40px;
  align-items: start;
}
.task-create__storage {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr);
  align-items: center;
  margin-top: 16px;
  color: #666666;
  font-size: 14px;
}
.task-create__storage > span {
  padding-right: 12px;
  text-align: right;
}
.task-create__form :deep(.n-form-item-label) {
  color: #666666;
  font-size: 14px;
}
.task-create__form :deep(.n-form-item-feedback-wrapper) {
  display: none;
}
.task-create__form :deep(.n-form-item) {
  margin-bottom: 16px;
}
.task-create__form :deep(.n-form-item:last-child) {
  margin-bottom: 0;
}
.task-create__table :deep(.n-data-table-base-table) {
  overflow: hidden;
}
.task-create__table :deep(.n-scrollbar-rail) {
  display: none;
}
.task-create__table :deep(table) {
  width: 100% !important;
  table-layout: fixed !important;
}
.task-create__table :deep(.n-data-table-th) {
  color: #666666;
  font-size: 14px;
  font-weight: 600;
  background: #f7f8fa;
}
.task-create__table :deep(.n-data-table-th__title) {
  white-space: nowrap;
}
.task-create__table :deep(.n-data-table-td) {
  font-size: 14px;
  vertical-align: top;
}
.task-create__table :deep(.n-data-table-th--expand),
.task-create__table :deep(.n-data-table-td--expand) {
  width: 0 !important;
  min-width: 0 !important;
  padding: 0 !important;
  border-right: none !important;
}
.task-create__table :deep(.n-data-table-expand-trigger) {
  display: none;
}
.task-create__table :deep(td:has(.task-create__origin)) {
  background: #f7f8fa;
  padding: 12px 16px 12px 48px;
}
.task-create__table :deep(.task-create__fill),
.task-create__table :deep(.n-data-table-td .n-input) {
  width: 100%;
  max-width: 100%;
}
.task-create__table :deep(.action-buttons) {
  justify-content: flex-start;
  flex-wrap: nowrap;
}
.task-create__table :deep(.n-checkbox) {
  white-space: nowrap;
}
.task-create__table :deep(.task-create__cell) {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.task-create__table :deep(.task-create__hint),
.task-create__table :deep(.task-create__stock) {
  color: #8a9099;
  font-size: 12px;
  line-height: 1.4;
}
.task-create__table :deep(.task-create__stock) {
  color: #8a5a00;
}
.task-create__table :deep(.task-create__stock[data-status='IN_STOCK']) {
  color: #137333;
}
.task-create__table :deep(.task-create__origin) {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px 32px;
  width: 100%;
}
.task-create__origin-form :deep(.n-form-item) {
  margin-bottom: 0;
}
.task-create__form :deep(.n-form-item-label__text) {
  white-space: nowrap;
}
.task-create__footer {
  position: sticky;
  bottom: 0;
  z-index: 8;
  display: flex;
  justify-content: flex-end;
  gap: 20px;
  margin: 12px -20px -20px;
  padding: 12px 20px;
  background: #ffffff;
  border-top: 1px solid #eeeeee;
}
@media (max-width: 1100px) {
  .task-create__pairs,
  .task-create__address-board {
    grid-template-columns: 1fr;
  }
  .task-create__table :deep(.task-create__origin) {
    grid-template-columns: 1fr;
  }
}
</style>
