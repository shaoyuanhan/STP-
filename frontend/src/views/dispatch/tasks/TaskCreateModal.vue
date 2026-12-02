<script setup lang="ts">
/**
 * 手工创建发运任务。一车一单，建单时只读查 WMS 库存。
 */
import { computed, h, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { DataTableColumns, FormInst, FormRules } from 'naive-ui'
import { NButton, NCheckbox, NForm, NInput, NTooltip, useMessage } from 'naive-ui'
import { checkWmsStock, createShippingTasks, getShippingTask, updateManualTask, updateTaskRoute } from '@/services/tasks'
import { getDefaultFreightRules } from '@/services/carriers'
import { listPickupPointRegions } from '@/services/pickupPoints'
import { previewRouteKm } from '@/lib/amapRoute'
import { formatPhone } from '@/utils/format'
import PhoneInput from '@/components/PhoneInput.vue'
import RouteAddressFields from './RouteAddressFields.vue'
import { describeApiError, VERSION_CONFLICT_TIP } from './shared'
import type { CarrierFreightRule, RegionOption, ShippingTaskDetail } from '@/types/api'

const props = defineProps<{ show: boolean; editTaskId?: number | null }>()
const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'success'): void
}>()

interface VehicleRow {
  key: number
  vin: string
  orderNo: string
  vehicleModel: string
  engineConfig: string
  cabinType: string
  planFreight: string
  /** 计划运费是否为按默认阶梯自动填入的值（自动值随里程重算更新，手动输入后不覆盖） */
  freightAuto?: boolean
  mileage: string
  mileageStatus: '' | 'loading' | 'ready' | 'failed'
  mileageToken: number
  ownOrigin: boolean
  region: string | null
  address: string
  contact: string
  phone: string
  factory: string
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
const regionCleared = ref(false)
let hydrating = false
let rowKey = 1

const business = reactive({
  customerName: '',
  applyNo: '',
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
})
const delivery = reactive({
  region: null as string | null,
  address: '',
  contact: '',
  phone: '',
})
const vehicles = ref<VehicleRow[]>([blankVehicle()])

const isEdit = computed(() => props.editTaskId != null)
const editDetail = ref<ShippingTaskDetail | null>(null)
// CRM 下发任务：主数据（客户/销售/车辆/工厂等）以 CRM 为准只读，仅放开起终点物流信息
const isCrmEdit = computed(() => isEdit.value && editDetail.value?.task.task_source === 'CRM')
const editLoading = ref(false)
const editError = ref('')
/** 编辑详情未返回前不挂表格，避免关闭后列切回可编辑、再次打开时补丁打坏 */
const vehicleTableReady = computed(() => props.show && (!isEdit.value || Boolean(editDetail.value)))
const vehicleTableKey = computed(() => (
  isEdit.value ? `${props.editTaskId}-${isCrmEdit.value ? 'crm' : 'manual'}` : 'create'
))
const regionCodeByArea = ref<Map<string, string>>(new Map())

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
    orderNo: '',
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
    stockStatus: '',
    stockText: '',
  }
}

function resetForm() {
  hydrating = true
  regionCleared.value = false
  business.customerName = ''
  business.applyNo = ''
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
  delivery.region = null
  delivery.address = ''
  delivery.contact = ''
  delivery.phone = ''
  vehicles.value = [blankVehicle()]
  editDetail.value = null
  editError.value = ''
  businessRef.value?.restoreValidation()
  pickupRef.value?.restoreValidation()
  deliveryRef.value?.restoreValidation()
  hydrating = false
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
    indexRegionCodes()
    applyEditRegions()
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
    if (province.value === code) return province.label
    for (const city of province.children ?? []) {
      if (city.value === code) return `${province.label}|${city.label}`
      for (const district of city.children ?? []) {
        if (district.value === code) return `${province.label}|${city.label}|${district.label}`
      }
    }
  }
  return ''
}

function normalizeArea(value: string): string {
  return value.split(/[|｜/／>＞、]+/).map((part) => part.trim()).filter(Boolean).join('|')
}

function indexRegionCodes() {
  const byArea = new Map<string, string>()
  for (const province of regionOptions.value) {
    for (const city of province.children ?? []) {
      for (const district of city.children ?? []) {
        byArea.set(`${province.label}|${city.label}|${district.label}`, district.value)
        // CRM 下发的省市区为无分隔符拼接格式，两种键都索引
        byArea.set(`${province.label}${city.label}${district.label}`, district.value)
      }
    }
  }
  regionCodeByArea.value = byArea
}

function areaKey(value: string): string {
  return normalizeArea(value).split('|').join('')
}

/** 省|市|区能对上用区；只有省、市时也选中市，级联显示已存地区而不是空占位。 */
function regionCodeOf(area: string): string | null {
  const normalized = normalizeArea(area)
  const exact = regionCodeByArea.value.get(normalized)
    ?? regionCodeByArea.value.get(normalized.split('|').join(''))
  if (exact) return exact
  const compact = areaKey(area)
  if (!compact) return null
  let best: { code: string; score: number } | null = null
  for (const province of regionOptions.value) {
    if (!compact.startsWith(province.label)) continue
    const afterProvince = compact.slice(province.label.length)
    if (!afterProvince) {
      const score = province.label.length
      if (!best || score > best.score) best = { code: province.value, score }
      continue
    }
    for (const city of province.children ?? []) {
      if (!afterProvince.startsWith(city.label)) continue
      const afterCity = afterProvince.slice(city.label.length)
      if (!afterCity) {
        const score = province.label.length + city.label.length + 1
        if (!best || score > best.score) best = { code: city.value, score }
        continue
      }
      for (const district of city.children ?? []) {
        if (afterCity === district.label) return district.value
      }
    }
  }
  return best?.code ?? null
}

function applyEditRegions() {
  const task = editDetail.value?.task
  if (!task || !regionCodeByArea.value.size) return
  pickup.region = regionCodeOf(task.pickup_area || '')
  delivery.region = regionCodeOf(task.delivery_area || '')
}

/** 编辑回显的预计里程是路线预算。没有预算时才用 CRM 计划里程占位。 */
function storedMileage(task: { mileage?: unknown; route_mileage?: unknown }): string {
  const route = task.route_mileage
  if (route !== null && route !== undefined && route !== '') return String(route)
  const planned = task.mileage
  if (planned !== null && planned !== undefined && planned !== '') return String(planned)
  return ''
}

/** 起终点相对已保存地址是否变了。空地区不算相同，由调用方决定要不要测算。 */
function endpointsChanged(): boolean {
  const task = editDetail.value?.task
  if (!task) return false
  const sameArea = (current: string, saved: string) => Boolean(current) && areaKey(current) === areaKey(saved || '')
  const sameText = (current: string, saved: string) => current.trim() === (saved || '').trim()
  return !sameArea(areaText(pickup.region), task.pickup_area || '')
    || !sameText(pickup.address, task.pickup_address || '')
    || !sameArea(areaText(delivery.region), task.delivery_area || '')
    || !sameText(delivery.address, task.delivery_address || '')
}

function endsReady(origin: string, destination: string): boolean {
  return Boolean(origin && destination)
}

function prefillEdit(detail: ShippingTaskDetail) {
  hydrating = true
  regionCleared.value = false
  const task = detail.task
  const vehicle = detail.vehicles[0]
  business.customerName = task.customer_name || ''
  business.applyNo = task.apply_no || ''
  business.region = task.region || ''
  business.salesPerson = task.sales_person || ''
  business.salesPhone = formatPhone(task.sales_phone, '')
  business.expectedPickup = task.customer_expected_pickup_time
    ? String(task.customer_expected_pickup_time).slice(0, 10)
    : null
  business.remark = task.remark || ''
  pickup.address = task.pickup_address || ''
  pickup.contact = task.pickup_contact || ''
  pickup.phone = formatPhone(task.pickup_phone, '')
  pickup.factory = task.factory || ''
  delivery.address = task.delivery_address || ''
  delivery.contact = task.receiver_name || ''
  delivery.phone = formatPhone(task.receiver_phone, '')
  applyEditRegions()
  const km = storedMileage(task)
  vehicles.value = [{
    ...blankVehicle(),
    vin: vehicle?.vin || '',
    orderNo: vehicle?.order_no || '',
    vehicleModel: vehicle?.vehicle_model || '',
    engineConfig: vehicle?.engine_config || '',
    cabinType: vehicle?.cabin_type || '',
    planFreight: vehicle?.plan_freight == null ? '' : String(vehicle.plan_freight),
    mileage: km,
    mileageStatus: km ? 'ready' : '',
  }]
  hydrating = false
}

let editRequest = 0
async function loadEditDetail() {
  const taskId = props.editTaskId
  if (taskId == null) return
  void loadDefaultFreightRules()
  const requestId = ++editRequest
  editLoading.value = true
  editError.value = ''
  try {
    const detail = await getShippingTask(taskId)
    if (requestId !== editRequest || !props.show || props.editTaskId !== taskId) return
    editDetail.value = detail
    prefillEdit(detail)
  } catch (error) {
    if (requestId !== editRequest || !props.show) return
    editDetail.value = null
    editError.value = describeApiError(error).message
  } finally {
    if (requestId === editRequest) editLoading.value = false
  }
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

function blankMileage(row: VehicleRow) {
  row.mileage = ''
  row.mileageStatus = ''
  if (row.freightAuto) {
    row.planFreight = ''
    row.freightAuto = false
  }
}

function restoreStoredMileage(row: VehicleRow) {
  const km = editDetail.value ? storedMileage(editDetail.value.task) : ''
  row.mileage = km
  row.mileageStatus = km ? 'ready' : ''
}

async function fillAllMileages() {
  const destination = destinationAddress()
  const recalc = !isEdit.value || endpointsChanged()
  const groups = new Map<string, { origin: string; items: Array<{ row: VehicleRow; token: number }> }>()
  for (const row of vehicles.value) {
    const origin = originAddress(row)
    const token = row.mileageToken + 1
    row.mileageToken = token
    if (!endsReady(origin, destination)) {
      // 地区被清空时不请求导航，里程显示「-」，直到两端再次齐全。
      if (!isEdit.value || regionCleared.value || regionOptions.value.length > 0) {
        blankMileage(row)
      }
      continue
    }
    if (!recalc) {
      restoreStoredMileage(row)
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
        autoFillPlanFreight(row)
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

function mileageHint(row: VehicleRow): string {
  if (row.mileageStatus === 'loading') return '正在按起终点测算导航里程…'
  if (row.mileageStatus === 'failed') return '导航测算失败，修改地址后自动重试'
  if (regionCleared.value || !row.mileage) return '省市区或地址不齐时不测算，补全起终点后自动重算'
  if (isEdit.value && endpointsChanged()) {
    return isCrmEdit.value
      ? '已按新的起终点重算，保存后写入系统测算里程。上游计划里程不变，此处不可手改'
      : '已按新的起终点重算，保存后写入系统测算里程。此处不可手改'
  }
  return isCrmEdit.value
    ? '系统测算里程。修改提车或交付地址后按导航重算。上游计划里程不变，此处不可手改'
    : '系统按起终点导航自动测算，不可手改'
}

function predictedArriveText(row: VehicleRow): string {
  if (!isEdit.value) return ''
  if (row.mileageStatus === 'loading') return '测算中…'
  const km = Number(row.mileage)
  const created = editDetail.value?.task.create_time
  if (!row.mileage || !Number.isFinite(km) || km <= 0 || !created) return '-'
  const base = new Date(String(created).replace(' ', 'T'))
  if (Number.isNaN(base.getTime())) return '-'
  const pickupArea = areaText(pickup.region) || editDetail.value?.task.pickup_area || ''
  const prepDays = pickupArea.includes('合肥') || pickupArea.includes('临沂') ? 1 : 2
  const arrival = new Date(base.getTime() + (prepDays * 24 + (km / 500) * 24) * 60 * 60 * 1000)
  arrival.setSeconds(0, 0)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${arrival.getFullYear()}-${pad(arrival.getMonth() + 1)}-${pad(arrival.getDate())} ${pad(arrival.getHours())}:${pad(arrival.getMinutes())}`
}

/** 新建任务：里程测算完成后按默认阶梯单价自动填入计划运费；手动修改过的值不覆盖，自动值随里程重算更新 */
function autoFillPlanFreight(row: VehicleRow) {
  if (isEdit.value) return
  if (row.planFreight.trim() !== '' && !row.freightAuto) return
  const km = Number(row.mileage)
  if (!Number.isFinite(km) || km <= 0) return
  const calc = calcDefaultFreight(km)
  if (!calc) return
  row.planFreight = String(calc.freight)
  row.freightAuto = true
}

/** 默认阶梯模板：起终点编辑后、或 CRM 未传计划运费时，按预计里程计算预计运费 */
const defaultFreightRules = ref<CarrierFreightRule[]>([])

async function loadDefaultFreightRules() {
  if (defaultFreightRules.value.length) return
  try {
    defaultFreightRules.value = await getDefaultFreightRules()
  } catch {
    defaultFreightRules.value = []
  }
  // 模板晚于里程测算返回时，补填新建行尚未计算的自动运费
  if (!isEdit.value) vehicles.value.forEach(autoFillPlanFreight)
}

function calcDefaultFreight(km: number): { freight: number; unitPrice: number } | null {
  const rules = defaultFreightRules.value
  if (!rules.length || !Number.isFinite(km) || km <= 0) return null
  const sorted = [...rules].sort((a, b) => Number(a.min_mileage) - Number(b.min_mileage))
  const hit = sorted.find((r) => {
    const min = Number(r.min_mileage)
    const max = r.max_mileage == null ? null : Number(r.max_mileage)
    return (min === 0 ? km >= 0 : km > min) && (max === null || km <= max)
  })
  if (!hit) return null
  return { freight: Number((km * Number(hit.unit_price)).toFixed(2)), unitPrice: Number(hit.unit_price) }
}

/** 预计运费：未改起终点且已有计划运费时按原值（CRM 计划运费）展示；改了起终点或上游未传时按里程重算 */
function expectedFreightOf(row: VehicleRow): { text: string; hint: string } {
  const task = editDetail.value?.task
  if (!task) return { text: '-', hint: '' }
  if (task.task_source === 'MANUAL' && row.planFreight.trim() !== '') {
    const manual = Number(row.planFreight)
    if (Number.isFinite(manual) && manual >= 0) {
      return { text: manual.toFixed(2), hint: '手工填写的计划运费' }
    }
  }
  const saved = task.plan_freight === null || task.plan_freight === undefined ? null : Number(task.plan_freight)
  const needCalc = endpointsChanged() || saved === null
  if (!needCalc && saved !== null) {
    return {
      text: saved.toFixed(2),
      hint: '上游计划运费。修改提车或交付地址后按新里程与默认阶梯单价重算',
    }
  }
  if (row.mileageStatus === 'loading') return { text: '测算中…', hint: '正在按起终点测算导航里程' }
  const km = Number(row.mileage)
  if (!row.mileage || !Number.isFinite(km) || km <= 0) {
    return { text: '-', hint: '省市区或地址不齐时不测算，补全起终点后自动重算' }
  }
  const calc = calcDefaultFreight(km)
  if (!calc) return { text: '-', hint: '默认阶梯模板未覆盖该里程，保存时由后端重算' }
  return {
    text: calc.freight.toFixed(2),
    hint: `按系统测算里程 × 默认阶梯单价计算（${km}km × ${calc.unitPrice}元/km），保存后写入计划运费`,
  }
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
  if (isEdit.value) {
    const row = vehicles.value[0]
    if (!editDetail.value) {
      message.warning(editError.value || '详情加载失败，请关闭后重试')
      return
    }
    if (!row || !VIN_RE.test(row.vin)) {
      message.warning('车辆明细缺失或 VIN 无效')
      return
    }
    if (!areaText(pickup.region) || !areaText(delivery.region)) {
      message.warning('请选择有效的省、市、区')
      return
    }
    submitting.value = true
    try {
      if (isCrmEdit.value) {
        await updateTaskRoute(props.editTaskId as number, {
          version: editDetail.value.task.version,
          section: 'all',
          pickupArea: areaText(pickup.region),
          pickupAddress: pickup.address.trim(),
          pickupContact: pickup.contact.trim(),
          pickupPhone: pickup.phone.trim(),
          deliveryArea: areaText(delivery.region),
          deliveryAddress: delivery.address.trim(),
          receiverName: delivery.contact.trim(),
          receiverPhone: delivery.phone.trim(),
        })
        message.success('起终点保存成功')
      } else {
        const result = await updateManualTask(props.editTaskId as number, {
          version: editDetail.value.task.version,
          customerName: business.customerName.trim(),
          applyNo: business.applyNo.trim(),
          region: business.region.trim() || undefined,
          salesPerson: business.salesPerson.trim() || undefined,
          salesPhone: business.salesPhone.trim() || undefined,
          customerExpectedPickupTime: business.expectedPickup || undefined,
          remark: business.remark.trim() || undefined,
          pickup: {
            factory: pickup.factory.trim() || undefined,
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
          vehicle: {
            orderNo: row.orderNo.trim(),
            vehicleModel: row.vehicleModel.trim() || undefined,
            engineConfig: row.engineConfig.trim() || undefined,
            cabinType: row.cabinType.trim() || undefined,
            planFreight: row.planFreight === '' ? undefined : Number(row.planFreight),
          },
        })
        message.success(result.message || '手工任务编辑成功')
      }
      emit('success')
      emit('update:show', false)
    } catch (error) {
      const desc = describeApiError(error)
      if (desc.code === 'D0001') {
        message.warning(VERSION_CONFLICT_TIP)
        void loadEditDetail()
      } else {
        message.error(desc.message)
      }
    } finally {
      submitting.value = false
    }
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
      applyNo: business.applyNo.trim() || undefined,
      region: business.region.trim() || undefined,
      salesPerson: business.salesPerson.trim() || undefined,
      salesPhone: business.salesPhone.trim() || undefined,
      customerExpectedPickupTime: business.expectedPickup || undefined,
      remark: business.remark.trim() || undefined,
      pickup: {
        factory: pickup.factory.trim() || undefined,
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
        orderNo: row.orderNo.trim() || undefined,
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

let stopDragScroll: (() => void) | null = null
function onTableMouseDown(event: MouseEvent) {
  if (event.button !== 0) return
  const target = event.target as HTMLElement | null
  if (!target || target.closest('input, textarea, button, a, .n-input, .n-checkbox')) return
  const host = event.currentTarget as HTMLElement | null
  const scroller = host?.querySelector<HTMLElement>('.n-scrollbar-container')
  if (!scroller || scroller.scrollWidth <= scroller.clientWidth) return
  const startX = event.clientX
  const startScrollLeft = scroller.scrollLeft
  const prevSelect = document.body.style.userSelect
  document.body.style.userSelect = 'none'
  const onMove = (ev: MouseEvent) => {
    scroller.scrollLeft = startScrollLeft - (ev.clientX - startX)
  }
  const cleanup = () => {
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', cleanup)
    document.body.style.userSelect = prevSelect
    stopDragScroll = null
  }
  stopDragScroll?.()
  stopDragScroll = cleanup
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', cleanup)
}

watch(() => props.show, (visible) => {
  editRequest += 1
  resetForm()
  if (!visible) return
  void loadRegions()
  void loadDefaultFreightRules()
  if (isEdit.value) void loadEditDetail()
})

onMounted(() => {
  if (!props.show) return
  void loadRegions()
  void loadDefaultFreightRules()
  if (isEdit.value) void loadEditDetail()
})

watch(
  () => [pickup.region, delivery.region] as const,
  (next, prev) => {
    if (hydrating || !props.show || !isEdit.value || !prev) return
    if ((prev[0] && !next[0]) || (prev[1] && !next[1])) regionCleared.value = true
    if (next[0] && next[1] && pickup.address.trim() && delivery.address.trim()) regionCleared.value = false
  },
)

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
      ]),
    },
  )
}

const vehicleColumns = computed<DataTableColumns<VehicleRow>>(() => {
  const regions = regionOptions.value
  // 在求值期捕获模式，保证详情加载后表格列随模式刷新
  const edit = isEdit.value
  const crm = isCrmEdit.value
  return [
  {
    type: 'expand',
    width: 0,
    expandable: (row) => row.ownOrigin && !edit,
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
        disabled: edit,
        onUpdateValue: (value: string) => onVinInput(row, value),
      }),
      row.stockText
        ? h('div', { class: 'task-create__stock' }, row.stockText)
        : null,
    ]),
  },
  {
    title: '订单号',
    key: 'orderNo',
    width: 150,
    render: (row: VehicleRow) => (crm
      ? h('div', {
        class: 'task-create__cell-ellipsis',
        title: row.orderNo || undefined,
      }, row.orderNo || '—')
      : h(NInput, {
        value: row.orderNo,
        maxlength: 64,
        placeholder: '可选',
        onUpdateValue: (value: string) => { row.orderNo = value },
      })),
  },
  {
    title: '车型',
    key: 'vehicleModel',
    width: 120,
    render: (row) => h(NInput, {
      value: row.vehicleModel,
      maxlength: 64,
      placeholder: '车型',
      disabled: crm,
      onUpdateValue: (value: string) => { row.vehicleModel = value },
    }),
  },
  {
    title: '发动机配置',
    key: 'engineConfig',
    width: 110,
    render: (row) => h(NInput, {
      value: row.engineConfig,
      maxlength: 64,
      placeholder: '发动机配置',
      disabled: crm,
      onUpdateValue: (value: string) => { row.engineConfig = value },
    }),
  },
  {
    title: '驾驶室',
    key: 'cabinType',
    width: 96,
    render: (row) => h(NInput, {
      value: row.cabinType,
      maxlength: 32,
      placeholder: '驾驶室',
      disabled: crm,
      onUpdateValue: (value: string) => { row.cabinType = value },
    }),
  },
  {
    title: '系统测算里程',
    key: 'mileage',
    width: 140,
    render: (row) => h(NTooltip, { trigger: 'hover' }, {
      trigger: () => h(NInput, {
        value: row.mileage ? `${row.mileage} km` : (row.mileageStatus === 'loading' ? '' : '-'),
        disabled: true,
        placeholder: row.mileageStatus === 'loading' ? '测算中…' : '-',
      }),
      default: () => mileageHint(row),
    }),
  },
  {
    title: '计划运费',
    key: 'planFreight',
    width: 112,
    render: (row) => {
      const input = h(NInput, {
        value: row.planFreight,
        placeholder: '元',
        disabled: crm,
        onUpdateValue: (value: string) => {
          row.planFreight = value
          row.freightAuto = false
        },
      })
      if (crm || edit) return input
      return h(NTooltip, { trigger: 'hover' }, {
        trigger: () => input,
        default: () => '按系统测算里程×默认阶梯单价自动填入，可手动修改；指派承运商后按承运商计费标准重算',
      })
    },
  },
  ...(edit ? [{
    title: '系统测算运费',
    key: 'expectedFreight',
    width: 130,
    render: (row: VehicleRow) => {
      const freight = expectedFreightOf(row)
      return h(NTooltip, { trigger: 'hover' }, {
        trigger: () => h(NInput, {
          value: freight.text,
          disabled: true,
          placeholder: '-',
        }),
        default: () => freight.hint,
      })
    },
  }, {
    title: '预计到达时间',
    key: 'predictedArrive',
    width: 176,
    render: (row: VehicleRow) => h(NInput, {
      value: predictedArriveText(row),
      disabled: true,
      placeholder: '-',
    }),
  }] : []),
  ...(edit ? [] : [{
    title: '操作',
    key: 'actions',
    width: 140,
    render: (row: VehicleRow) => h('div', { class: 'action-buttons' }, [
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
  }]),
  ]
})

onBeforeUnmount(() => {
  submitting.value = false
  window.clearTimeout(mileageTimer)
  stopDragScroll?.()
})
</script>

<template>
  <div v-show="show" class="task-create">
    <header class="task-create__header">
      <h2 class="stp-page__title">{{ isEdit ? `编辑发运任务 · ${editDetail?.task.task_no ?? ''}` : '新建发运任务' }}</h2>
      <p class="task-create__sub">{{ isCrmEdit ? '客户与车辆主数据以 CRM 下发为准，仅可修改起终点物流信息。' : isEdit ? 'VIN 不可修改，换车请取消后重新建单。' : '一次提交多台车，共用一个交付终点。每台车可以单独起点，系统测算里程按起终点导航距离自动计算。' }}</p>
      <div v-if="isEdit && editError" class="task-create__edit-error">
        <span>{{ editError }}</span>
        <n-button size="small" type="primary" @click="loadEditDetail">重试</n-button>
      </div>
    </header>

    <n-card :bordered="false" class="page-card task-create__card">
      <section class="task-create__section">
        <div class="task-create__section-head">
          <span class="task-create__section-bar" />
          <h3>基础信息</h3>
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
              <n-input v-model:value="business.customerName" maxlength="128" :disabled="isCrmEdit" placeholder="请输入客户名称" />
            </n-form-item>
            <n-form-item label="发运申请号">
              <n-input v-model:value="business.applyNo" maxlength="64" :disabled="isCrmEdit" placeholder="可选" />
            </n-form-item>
            <n-form-item label="大区">
              <n-input v-model:value="business.region" maxlength="64" :disabled="isCrmEdit" placeholder="可选" />
            </n-form-item>
            <n-form-item label="销售人员">
              <n-input v-model:value="business.salesPerson" maxlength="64" :disabled="isCrmEdit" placeholder="可选" />
            </n-form-item>
            <n-form-item label="销售电话">
              <PhoneInput v-model="business.salesPhone" :disabled="submitting || isCrmEdit" placeholder="可选" />
            </n-form-item>
            <n-form-item label="预计提车时间">
              <n-date-picker
                v-model:formatted-value="business.expectedPickup"
                type="date"
                value-format="yyyy-MM-dd"
                :disabled="isCrmEdit"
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
                :disabled="isCrmEdit"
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
                :disabled-fields="isCrmEdit ? ['point', 'factory'] : undefined"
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
          </div>
        </div>
      </section>

      <section class="task-create__section">
        <div class="task-create__section-head">
          <span class="task-create__section-bar" />
          <h3>车辆明细</h3>
          <span class="task-create__section-note">系统测算里程按每台车的起点到交付终点自动计算</span>
          <div v-if="!isEdit" class="task-create__section-extra">
            <n-button size="small" :loading="checking" @click="checkRows(vehicles)">批量重查库存</n-button>
            <n-button size="small" type="primary" ghost :disabled="!canSubmit" @click="addVehicle">添加车辆</n-button>
          </div>
        </div>
        <div class="task-create__table-wrap" @mousedown="onTableMouseDown">
          <n-data-table
            v-if="vehicleTableReady"
            :key="vehicleTableKey"
            class="task-create__table"
            size="small"
            :columns="vehicleColumns"
            :data="vehicles"
            :row-key="vehicleRowKey"
            :expanded-row-keys="expandedKeys"
            :scroll-x="isEdit ? 1280 : 1120"
            :bordered="false"
            :single-line="false"
          />
        </div>
      </section>
    </n-card>

    <div class="task-create__footer">
      <n-button type="primary" :loading="submitting" :disabled="isEdit && (editLoading || !editDetail)" @click="submit">{{ isEdit ? '保存编辑' : '创建' }}</n-button>
      <n-button :disabled="submitting" @click="close">{{ isEdit ? '返回' : '取消' }}</n-button>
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
.task-create__edit-error {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 8px;
  color: #d03050;
  font-size: 13px;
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
.task-create__table :deep(.task-create__cell-ellipsis) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
