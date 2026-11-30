<script setup lang="ts">
/**
 * 司机端 - 任务详情与节点操作（H5）
 * 提车（照片强制）→ 等待 WMS 出库 → 到达（在途才可操作，回填实际运费）→ 结单
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import StatusBadge from '@/components/portal/StatusBadge.vue'
import PhotoUploader from '@/components/portal/PhotoUploader.vue'
import ArriveLocationPicker from '@/components/portal/ArriveLocationPicker.vue'
import {
  devWmsOutbound, driverArrive, driverFinish, driverPickup,
  fetchDriverExceptions, fetchDriverTask, reportDriverException,
} from '@/services/portal'
import type { DriverException, PortalTaskDetail } from '@/services/portal'
import { isPreArrivalTaskStatus } from '@/types/api'
import { formatPhone } from '@/utils/format'

const route = useRoute()
const router = useRouter()
const message = useMessage()

const loading = ref(false)
const submitting = ref(false)
const detail = ref<PortalTaskDetail | null>(null)
const taskId = computed(() => Number(route.params.id))

const action = computed(() => detail.value?.allowed_actions?.[0] ?? '')
const task = computed(() => detail.value?.task)

const sheet = reactive<{ show: boolean; type: 'PICKUP' | 'ARRIVE' | 'FINISH' | 'EXCEPTION' | '' }>({
  show: false,
  type: '',
})

const activeTab = ref<'log' | 'vehicle' | 'exception'>('log')

const pickupForm = reactive({ photos: [] as string[], pickup_date: null as string | null })
const arriveForm = reactive({
  photos: [] as string[],
  actual_freight: null as number | null,
  exception_fee: 0 as number | null,
  exception_desc: '',
  longitude: null as number | null,
  latitude: null as number | null,
  location_desc: '',
})
const finishForm = reactive({ photos: [] as string[], receiver: '', remark: '' })
const exceptions = ref<DriverException[]>([])
const exceptionForm = reactive({
  request_no: '',
  exception_type: null as string | null,
  delay_days: 0 as number | null,
  reason: '',
  attachments: [] as string[],
})
const exceptionTypeOptions = ['发运前异常', '在途异常', '签收异常'].map(value => ({ label: value, value }))
const exceptionStatusLabels = { PENDING: '待审批', APPROVED: '已通过', REJECTED: '已驳回' } as const

const minPhotos = computed(() => detail.value?.pickup_photo_min ?? 4)
const canReportException = computed(() => isPreArrivalTaskStatus(task.value?.status))
const timelinessText = computed(() => {
  const value = task.value?.timeliness
  if (!value) return ''
  const label = { PUNCTUAL: '准点', WITHIN_GRACE: '晚点', OVER_GRACE: '超时' }[value] || value
  const delay = formatDelay(task.value?.delay_minutes)
  return delay ? `${label} ${delay}` : label
})

const timeline = computed(() =>
  (detail.value?.status_logs ?? []).map((log) => ({
    id: log.id,
    time: log.create_time,
    title: log.to_status_name || log.to_status,
    source: log.source,
    operator: log.operator,
    remark: log.remark,
    photos: log.photos ? (JSON.parse(log.photos) as string[]) : [],
  }))
)

const timelineExpanded = ref(false)
const TIMELINE_COLLAPSED_COUNT = 4
const visibleTimeline = computed(() =>
  timelineExpanded.value ? timeline.value : timeline.value.slice(0, TIMELINE_COLLAPSED_COUNT)
)

const sheetTitle = computed(() => {
  if (sheet.type === 'PICKUP') return '确认提车'
  if (sheet.type === 'ARRIVE') return '确认到达'
  if (sheet.type === 'EXCEPTION') return '异常上报'
  return '完成交接并结单'
})

function resetActionForms() {
  sheet.show = false
  sheet.type = ''
  pickupForm.photos = []
  pickupForm.pickup_date = null
  arriveForm.photos = []
  arriveForm.actual_freight = null
  arriveForm.exception_fee = 0
  arriveForm.exception_desc = ''
  arriveForm.longitude = null
  arriveForm.latitude = null
  arriveForm.location_desc = ''
  finishForm.photos = []
  finishForm.receiver = ''
  finishForm.remark = ''
  exceptionForm.request_no = ''
  exceptionForm.exception_type = null
  exceptionForm.delay_days = 0
  exceptionForm.reason = ''
  exceptionForm.attachments = []
  timelineExpanded.value = false
  activeTab.value = 'log'
}

async function load() {
  const id = taskId.value
  loading.value = true
  detail.value = null
  exceptions.value = []
  try {
    const [taskDetail, exceptionList] = await Promise.all([
      fetchDriverTask(id),
      fetchDriverExceptions(id),
    ])
    if (id !== taskId.value) return
    detail.value = taskDetail
    exceptions.value = exceptionList
  } catch (e) {
    if (id !== taskId.value) return
    message.error(e instanceof Error ? e.message : '任务加载失败')
  } finally {
    if (id === taskId.value) loading.value = false
  }
}

function openSheet(type: 'PICKUP' | 'ARRIVE' | 'FINISH' | 'EXCEPTION') {
  sheet.type = type
  sheet.show = true
  if (type === 'PICKUP') {
    pickupForm.photos = []
    pickupForm.pickup_date = null
  } else if (type === 'ARRIVE') {
    arriveForm.photos = []
    arriveForm.actual_freight = task.value?.plan_freight == null ? null : Number(task.value.plan_freight)
    arriveForm.exception_fee = 0
    arriveForm.exception_desc = ''
    arriveForm.longitude = null
    arriveForm.latitude = null
    arriveForm.location_desc = ''
  } else if (type === 'EXCEPTION') {
    exceptionForm.request_no = createRequestNo()
    exceptionForm.exception_type = null
    exceptionForm.delay_days = 0
    exceptionForm.reason = ''
    exceptionForm.attachments = []
  } else {
    finishForm.photos = []
    finishForm.receiver = ''
    finishForm.remark = ''
  }
}

function closeSheet() {
  if (submitting.value) return
  sheet.show = false
}

async function submit() {
  if (!detail.value) return
  const version = detail.value.task.version
  submitting.value = true
  try {
    if (sheet.type === 'PICKUP') {
      if (pickupForm.photos.length < minPhotos.value) {
        message.warning(`请至少上传 ${minPhotos.value} 张提车照片`)
        return
      }
      if (pickupForm.pickup_date) {
        const picked = new Date(pickupForm.pickup_date.replace(' ', 'T')).getTime()
        if (picked > Date.now()) {
          message.warning('实际提车时间不能晚于当前时间')
          return
        }
      }
      const picked = await driverPickup(taskId.value, {
        version,
        photos: pickupForm.photos,
        pickup_date: pickupForm.pickup_date || undefined,
      })
      message.success(picked.status === 'IN_TRANSIT' ? '提车确认成功，任务已进入在途' : '提车确认成功，等待仓库出库')
    } else if (sheet.type === 'ARRIVE') {
      if (!arriveForm.actual_freight || arriveForm.actual_freight <= 0) {
        message.warning('请填写实际运费')
        return
      }
      if ((arriveForm.exception_fee ?? 0) > 0 && !arriveForm.exception_desc.trim()) {
        message.warning('异常费用大于 0 时请填写异常描述')
        return
      }
      const res = await driverArrive(taskId.value, {
        version,
        photos: arriveForm.photos,
        actual_freight: arriveForm.actual_freight,
        exception_fee: arriveForm.exception_fee ?? 0,
        exception_desc: arriveForm.exception_desc.trim() || undefined,
        longitude: arriveForm.longitude ?? undefined,
        latitude: arriveForm.latitude ?? undefined,
        location_desc: arriveForm.location_desc.trim() || undefined,
      })
      message.success(`到达确认成功，运费单 ${res.freight_no}`)
    } else if (sheet.type === 'EXCEPTION') {
      if (!exceptionForm.exception_type) {
        message.warning('请选择异常类型')
        return
      }
      if (!Number.isFinite(Number(exceptionForm.delay_days)) || Number(exceptionForm.delay_days) < 0
        || Math.round(Number(exceptionForm.delay_days) * 2) !== Number(exceptionForm.delay_days) * 2) {
        message.warning('申报延期天数必须为大于或等于 0 的半天的整数倍')
        return
      }
      if (!exceptionForm.reason.trim()) {
        message.warning('请填写异常原因')
        return
      }
      const res = await reportDriverException(taskId.value, {
        request_no: exceptionForm.request_no,
        exception_type: exceptionForm.exception_type,
        delay_days: Number(exceptionForm.delay_days),
        reason: exceptionForm.reason.trim(),
        attachments: exceptionForm.attachments,
      })
      message.success(res.idempotent ? '该异常已提交，请勿重复上报' : '异常上报成功，等待审批')
      activeTab.value = 'exception'
    } else {
      await driverFinish(taskId.value, {
        version,
        photos: finishForm.photos,
        receiver: finishForm.receiver || undefined,
        remark: finishForm.remark || undefined,
      })
      message.success('任务已结单')
    }
    sheet.show = false
    await load()
  } catch (e) {
    message.error(e instanceof Error ? e.message : '操作失败')
    await load()
  } finally {
    submitting.value = false
  }
}

async function simulateOutbound() {
  submitting.value = true
  try {
    await devWmsOutbound(taskId.value)
    message.success('已模拟 WMS 出库，任务进入在途')
    await load()
  } catch (e) {
    message.error(e instanceof Error ? e.message : '操作失败')
    await load()
  } finally {
    submitting.value = false
  }
}

function onArriveLocation(value: { longitude: number | null; latitude: number | null; address: string }) {
  arriveForm.longitude = value.longitude
  arriveForm.latitude = value.latitude
  arriveForm.location_desc = value.address
}

function money(v: string | number | null | undefined) {
  return v == null ? '-' : `¥${Number(v).toFixed(2)}`
}

function formatDelay(value: unknown) {
  if (value === null || value === undefined || value === '') return ''
  const totalMinutes = Math.round(Number(value))
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return ''
  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60
  return [
    days > 0 ? `${days} 天` : '',
    hours > 0 ? `${hours} 小时` : '',
    minutes > 0 || (!days && !hours) ? `${minutes} 分` : '',
  ].filter(Boolean).join(' ')
}

function telHref(value: string | null | undefined) {
  return `tel:${String(value || '').replace(/[^\d+]/g, '')}`
}

function createRequestNo() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

const SOURCE_LABELS: Record<string, string> = {
  CRM: 'CRM 系统', STP: 'STP 系统', CARRIER: '承运商', DRIVER: '司机', WMS: 'WMS 系统', SQ: '狮桥物流',
}

function sourceKey(source?: string | null) {
  return source && SOURCE_LABELS[source] ? source : 'STP'
}

function sourceLabel(source?: string | null) {
  return (source && SOURCE_LABELS[source]) || '系统'
}

watch(taskId, (id, prev) => {
  if (!Number.isFinite(id) || id <= 0 || id === prev) return
  resetActionForms()
  void load()
})

onMounted(load)
</script>

<template>
  <div class="ddetail">
    <div class="ddetail__bar">
      <button type="button" class="ddetail__back" aria-label="返回任务列表" @click="router.push('/m/tasks')">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M15 5 8 12l7 7" />
        </svg>
      </button>
      <span class="ddetail__bar-title">任务详情</span>
      <span class="ddetail__bar-right" />
    </div>

    <n-spin :show="loading">
      <template v-if="detail && task">
        <section class="ddetail__hero">
          <div class="ddetail__hero-top">
            <div class="ddetail__no-wrap">
              <span class="ddetail__no-label">任务单号</span>
              <span class="ddetail__no">{{ task.task_no }}</span>
            </div>
            <span class="ddetail__status">
              <StatusBadge :status="task.status" size="small" />
            </span>
          </div>
          <div v-if="task.vins" class="ddetail__vin">
            <span class="ddetail__vin-label">VIN</span>
            <span class="ddetail__vin-value">{{ task.vins }}</span>
          </div>
          <div v-if="task.order_no" class="ddetail__order">
            <em>订单</em>{{ task.order_no }}
          </div>
          <div class="ddetail__route">
            <div class="ddetail__route-row">
              <i class="ddetail__pin ddetail__pin--from">提</i>
              <div class="ddetail__route-text">
                <em>提车地点</em>
                <span>{{ task.pickup_address || task.ship_location || task.pickup_area || '-' }}</span>
                <small v-if="task.pickup_contact || task.pickup_phone" class="ddetail__route-contact">
                  {{ task.pickup_contact || '提车联系人' }}
                  <a v-if="task.pickup_phone" :href="telHref(task.pickup_phone)">{{ formatPhone(task.pickup_phone) }}</a>
                </small>
              </div>
            </div>
            <div class="ddetail__route-line" />
            <div class="ddetail__route-row">
              <i class="ddetail__pin ddetail__pin--to">送</i>
              <div class="ddetail__route-text">
                <em>送达地点</em>
                <span>{{ task.delivery_address || task.delivery_area || '-' }}</span>
                <small v-if="task.receiver_name || task.receiver_phone" class="ddetail__route-contact">
                  {{ task.receiver_name || '收车联系人' }}
                  <a v-if="task.receiver_phone" :href="telHref(task.receiver_phone)">{{ formatPhone(task.receiver_phone) }}</a>
                </small>
              </div>
            </div>
          </div>
        </section>

        <section class="ddetail__card">
          <h2 class="ddetail__section-title">运输信息</h2>
          <div class="ddetail__row"><span>客户</span><b>{{ task.customer_name }}</b></div>
          <div class="ddetail__row"><span>承运商</span><b>{{ task.carrier_name || '-' }}</b></div>
          <div class="ddetail__row"><span>承运单号</span><b class="ddetail__mono">{{ task.transport_no || '-' }}</b></div>
          <div class="ddetail__row"><span>计划提车日期</span><b>{{ task.plan_pickup_date || '-' }}</b></div>
          <div v-if="task.estimated_arrive_time" class="ddetail__row">
            <span>承运商预计到达</span><b>{{ task.estimated_arrive_time }}</b>
          </div>
          <div v-if="task.predicted_arrive_time" class="ddetail__row">
            <span>预测到达时间</span><b>{{ task.predicted_arrive_time }}</b>
          </div>
          <div class="ddetail__row"><span>CRM 计划里程</span><b>{{ task.mileage == null ? '-' : `${task.mileage} km` }}</b></div>
          <div class="ddetail__row">
            <span>计划运费</span>
            <b class="ddetail__money">{{ money(task.plan_freight) }}</b>
          </div>
          <div v-if="task.ship_time" class="ddetail__row"><span>提车时间</span><b>{{ task.ship_time }}</b></div>
          <div v-if="task.outbound_date" class="ddetail__row"><span>出库时间</span><b>{{ task.outbound_date }}</b></div>
        </section>

        <section v-if="task.arrive_time" class="ddetail__card">
          <h2 class="ddetail__section-title">到达结果</h2>
          <div class="ddetail__row"><span>实际起点</span><b>{{ task.actual_start_address || '-' }}</b></div>
          <div class="ddetail__row"><span>实际终点</span><b>{{ task.actual_end_address || '-' }}</b></div>
          <div class="ddetail__row">
            <span>实际里程</span><b>{{ task.actual_mileage == null ? '待补算' : `${task.actual_mileage} km` }}</b>
          </div>
          <div class="ddetail__row">
            <span>实际运费（不含异常费用）</span>
            <b class="ddetail__money">{{ money(task.actual_freight) }}</b>
          </div>
          <div class="ddetail__row">
            <span>异常费用</span><b class="ddetail__money">{{ money(task.exception_fee ?? 0) }}</b>
          </div>
          <div v-if="task.exception_desc" class="ddetail__row"><span>异常描述</span><b>{{ task.exception_desc }}</b></div>
          <div v-if="timelinessText" class="ddetail__row"><span>运输时效</span><b>{{ timelinessText }}</b></div>
          <div class="ddetail__row"><span>到达时间</span><b>{{ task.arrive_time }}</b></div>
          <div v-if="task.finish_time" class="ddetail__row"><span>结单时间</span><b>{{ task.finish_time }}</b></div>
        </section>

        <section v-if="action" class="ddetail__action">
          <template v-if="action === 'PICKUP'">
            <div class="ddetail__action-head">
              <span class="ddetail__action-step">当前节点</span>
              <span class="ddetail__action-name">待提车</span>
            </div>
            <div class="ddetail__hint">请核对车辆后拍摄提车照片并确认提车</div>
            <n-button type="primary" size="large" block class="ddetail__cta" @click="openSheet('PICKUP')">确认提车</n-button>
          </template>
          <template v-else-if="action === 'WAIT_OUTBOUND'">
            <div class="ddetail__action-head">
              <span class="ddetail__action-step">当前节点</span>
              <span class="ddetail__action-name">等待出库</span>
            </div>
            <div class="ddetail__hint">已提车，等待仓库出库。出库后任务进入在途，即可确认到达。</div>
            <div v-if="detail.dev_tools" class="ddetail__dev">
              <span>本地演示工具</span>
              <n-button size="small" :loading="submitting" @click="simulateOutbound">模拟 WMS 出库</n-button>
            </div>
          </template>
          <template v-else-if="action === 'ARRIVE'">
            <div class="ddetail__action-head">
              <span class="ddetail__action-step">当前节点</span>
              <span class="ddetail__action-name">在途运输中</span>
            </div>
            <div class="ddetail__hint">车辆在途，到达后请回填实际运费并确认到达</div>
            <n-button type="primary" size="large" block class="ddetail__cta" @click="openSheet('ARRIVE')">确认到达</n-button>
          </template>
          <template v-else-if="action === 'FINISH'">
            <div class="ddetail__action-head">
              <span class="ddetail__action-step">当前节点</span>
              <span class="ddetail__action-name">已到达</span>
            </div>
            <div class="ddetail__hint">已到达，请与客户完成车辆交接后结单</div>
            <n-button type="primary" size="large" block class="ddetail__cta" @click="openSheet('FINISH')">完成交接并结单</n-button>
          </template>
          <n-button
            v-if="canReportException"
            size="large"
            block
            class="ddetail__exception-button"
            @click="openSheet('EXCEPTION')"
          >异常上报</n-button>
        </section>

        <section class="ddetail__card">
          <div class="ddetail__tabs">
            <button
              type="button"
              class="ddetail__tab"
              :class="{ 'ddetail__tab--active': activeTab === 'log' }"
              @click="activeTab = 'log'"
            >节点记录</button>
            <button
              type="button"
              class="ddetail__tab"
              :class="{ 'ddetail__tab--active': activeTab === 'vehicle' }"
              @click="activeTab = 'vehicle'"
            >车辆信息</button>
            <button
              type="button"
              class="ddetail__tab"
              :class="{ 'ddetail__tab--active': activeTab === 'exception' }"
              @click="activeTab = 'exception'"
            >异常记录{{ exceptions.length ? ` ${exceptions.length}` : '' }}</button>
          </div>

          <div v-if="activeTab === 'log'">
            <div v-if="!timeline.length" class="ddetail__empty">暂无记录</div>
            <div v-for="item in visibleTimeline" :key="item.id" class="dlog">
              <i class="dlog__dot" :class="`dlog__dot--${sourceKey(item.source)}`" />
              <div class="dlog__body">
                <div class="dlog__head">
                  <span class="dlog__title">{{ item.title }}</span>
                  <span class="dlog__time">{{ item.time }}</span>
                </div>
                <div class="dlog__meta">
                  <span class="dlog__chip" :class="`dlog__chip--${sourceKey(item.source)}`">{{ sourceLabel(item.source) }}</span>
                  <span class="dlog__operator">{{ item.operator || '-' }}</span>
                </div>
                <div v-if="item.remark" class="dlog__remark">{{ item.remark }}</div>
                <div v-if="item.photos.length" class="dlog__photos">
                  <a v-for="(url, idx) in item.photos" :key="idx" :href="url" target="_blank" class="dlog__photo">
                    <img :src="url" :alt="item.title" width="120" height="120" loading="lazy" />
                  </a>
                </div>
              </div>
            </div>
            <button
              v-if="timeline.length > TIMELINE_COLLAPSED_COUNT"
              type="button"
              class="ddetail__toggle"
              @click="timelineExpanded = !timelineExpanded"
            >
              {{ timelineExpanded ? '收起记录' : `展开全部 ${timeline.length} 条记录` }}
              <span class="ddetail__toggle-arrow" :class="{ 'ddetail__toggle-arrow--up': timelineExpanded }" />
            </button>
          </div>

          <div v-else-if="activeTab === 'exception'">
            <div v-if="!exceptions.length" class="ddetail__empty">暂无异常上报记录</div>
            <article v-for="item in exceptions" :key="item.id" class="dexception">
              <div class="dexception__head">
                <b>{{ item.exception_type }}</b>
                <span class="dexception__status" :class="`dexception__status--${item.status.toLowerCase()}`">
                  {{ exceptionStatusLabels[item.status] }}
                </span>
              </div>
              <div class="dexception__meta">{{ item.report_no }} · {{ item.report_time }}</div>
              <div class="dexception__reason">{{ item.reason }}</div>
              <div class="dexception__row"><span>申报延期</span><b>{{ Number(item.delay_days || 0) }} 天</b></div>
              <div v-if="item.attachments.length" class="dexception__attachments">
                <a
                  v-for="(url, index) in item.attachments"
                  :key="url"
                  :href="url"
                  target="_blank"
                  rel="noopener noreferrer"
                >异常照片 {{ index + 1 }}</a>
              </div>
              <div v-if="item.status !== 'PENDING'" class="dexception__review">
                <div v-if="item.before_predicted_arrive_time" class="dexception__row">
                  <span>审批前预测到达</span><b>{{ item.before_predicted_arrive_time }}</b>
                </div>
                <div v-if="item.approved_arrive_time" class="dexception__row">
                  <span>核准后到达</span><b>{{ item.approved_arrive_time }}</b>
                </div>
                <div class="dexception__row"><span>审批人</span><b>{{ item.reviewer_name || '-' }}</b></div>
                <div class="dexception__row"><span>审批时间</span><b>{{ item.review_time || '-' }}</b></div>
                <div v-if="item.review_comment" class="dexception__comment">{{ item.review_comment }}</div>
              </div>
            </article>
          </div>

          <div v-else class="dvehicle">
            <template v-if="detail.vehicles?.length">
              <div v-for="v in detail.vehicles" :key="v.id" class="dvehicle__block">
                <div class="dvehicle__row"><span>VIN</span><b class="ddetail__mono">{{ v.vin }}</b></div>
                <div class="dvehicle__row"><span>车型</span><b>{{ v.vehicle_model || '-' }}</b></div>
                <div class="dvehicle__row"><span>发动机配置</span><b>{{ v.engine_config || '-' }}</b></div>
                <div class="dvehicle__row"><span>驾驶室类型</span><b>{{ v.cabin_type || '-' }}</b></div>
                <div class="dvehicle__row"><span>订单号</span><b>{{ v.order_no || '-' }}</b></div>
                <div class="dvehicle__row"><span>计划运费</span><b class="ddetail__money">{{ money(v.plan_freight) }}</b></div>
              </div>
            </template>
            <div v-else class="ddetail__empty">暂无车辆信息</div>
          </div>
        </section>
      </template>

      <div v-else-if="!loading" class="ddetail__card ddetail__empty">任务不存在或未指派给您</div>
    </n-spin>

    <!-- 操作面板 -->
    <div v-if="sheet.show" class="sheet">
      <div class="sheet__mask" @click="closeSheet" />
      <div class="sheet__panel" role="dialog" aria-modal="true" :aria-label="sheetTitle">
        <div class="sheet__head">
          <span class="sheet__title">{{ sheetTitle }}</span>
          <button type="button" class="sheet__close" aria-label="关闭操作面板" @click="closeSheet">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>

        <div class="sheet__body">
          <template v-if="sheet.type === 'PICKUP'">
            <div class="sheet__label">提车照片 <em>必传，固定 {{ minPhotos }} 张</em></div>
            <PhotoUploader v-model="pickupForm.photos" :min="minPhotos" :max="minPhotos" />
            <div class="sheet__label">实际提车时间（选填）</div>
            <n-date-picker
              v-model:formatted-value="pickupForm.pickup_date"
              type="datetime"
              value-format="yyyy-MM-dd HH:mm:ss"
              :is-date-disabled="(ts: number) => ts > Date.now()"
              clearable
              style="width: 100%"
            />
          </template>

          <template v-else-if="sheet.type === 'ARRIVE'">
            <div class="sheet__plan">计划运费 <b>{{ money(task?.plan_freight) }}</b></div>
            <div class="sheet__label">实际运费（元）<em>必填</em></div>
            <n-input-number
              v-model:value="arriveForm.actual_freight"
              :min="0.01"
              :precision="2"
              placeholder="请输入实际运费"
              style="width: 100%"
            />
            <div class="sheet__label">异常费用（元）</div>
            <n-input-number
              v-model:value="arriveForm.exception_fee"
              :min="0"
              :precision="2"
              placeholder="无异常费用填 0"
              style="width: 100%"
            />
            <div class="sheet__label">异常描述<em v-if="(arriveForm.exception_fee ?? 0) > 0">必填</em></div>
            <n-input
              v-model:value="arriveForm.exception_desc"
              type="textarea"
              :rows="3"
              maxlength="500"
              show-count
              placeholder="异常费用大于 0 时必填，请说明费用原因"
            />
            <div class="sheet__label">到达位置</div>
            <ArriveLocationPicker
              :longitude="arriveForm.longitude"
              :latitude="arriveForm.latitude"
              :address="arriveForm.location_desc"
              :fallback-address="task?.delivery_address || task?.delivery_area || ''"
              @update="onArriveLocation"
            />
            <div class="sheet__plan">实际里程由系统按任务起点与到达位置自动计算，无需手填。</div>
            <div class="sheet__label">到达照片（选填）</div>
            <PhotoUploader v-model="arriveForm.photos" :max="6" />
          </template>

          <template v-else-if="sheet.type === 'EXCEPTION'">
            <div class="sheet__label">异常类型<em>必填</em></div>
            <n-select
              v-model:value="exceptionForm.exception_type"
              :options="exceptionTypeOptions"
              placeholder="请选择异常类型"
            />
            <div class="sheet__label">申报延期天数</div>
            <n-input-number
              v-model:value="exceptionForm.delay_days"
              :min="0"
              :max="999.5"
              :step="0.5"
              placeholder="支持半天，如 0.5；无需延期填 0"
              style="width: 100%"
            />
            <div class="sheet__label">异常原因<em>必填</em></div>
            <n-input
              v-model:value="exceptionForm.reason"
              type="textarea"
              :rows="4"
              maxlength="500"
              show-count
              placeholder="请说明异常情况、当前位置和预计影响"
            />
            <div class="sheet__label">异常照片（选填）</div>
            <PhotoUploader v-model="exceptionForm.attachments" :max="6" />
          </template>

          <template v-else>
            <div class="sheet__label">交接照片（选填）</div>
            <PhotoUploader v-model="finishForm.photos" :max="6" />
            <div class="sheet__label">接车人（选填）</div>
            <n-input v-model:value="finishForm.receiver" placeholder="客户接车人姓名" />
            <div class="sheet__label">备注（选填）</div>
            <n-input v-model:value="finishForm.remark" type="textarea" :rows="2" placeholder="车辆状态、异常说明等" />
          </template>
        </div>

        <div class="sheet__footer">
          <n-button size="large" class="sheet__btn" @click="closeSheet">取消</n-button>
          <n-button type="primary" size="large" class="sheet__btn sheet__btn--primary" :loading="submitting" @click="submit">
            确认提交
          </n-button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ddetail {
  padding-bottom: 12px;
}
.ddetail__bar {
  position: sticky;
  top: -12px;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: -12px -12px 12px;
  padding: 8px 12px;
  border-bottom: 1px solid #eeeeee;
  background: #ffffff;
}
.ddetail__back {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #ffffff;
  color: #2d3033;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
}
.ddetail__back:hover {
  border-color: #1890ff;
  color: #1890ff;
}
.ddetail__back:focus-visible,
.ddetail__tab:focus-visible,
.ddetail__toggle:focus-visible,
.sheet__close:focus-visible {
  outline: 2px solid #1890ff;
  outline-offset: 2px;
}
.ddetail__back svg {
  width: 17px;
  height: 17px;
}
.ddetail__bar-title {
  color: #2d3033;
  font-size: 15px;
  font-weight: 600;
}
.ddetail__bar-right {
  width: 32px;
}
.ddetail__hero,
.ddetail__card,
.ddetail__action {
  padding: 16px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #ffffff;
  color: #2d3033;
}
.ddetail__hero-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.ddetail__no-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.ddetail__no-label {
  color: #666666;
  font-size: 11px;
}
.ddetail__no {
  display: inline-block;
  color: #2d3033;
  font-family: 'DIN Alternate', 'Roboto Mono', Menlo, monospace;
  font-size: 20px;
  font-weight: 600;
  letter-spacing: 0.3px;
  overflow-wrap: anywhere;
}
.ddetail__status {
  flex: none;
  font-size: 12px;
}
.ddetail__status :deep(.status-text) {
  font-size: 12px;
  line-height: 18px;
}
.ddetail__vin {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #f5f6fb;
}
.ddetail__vin-label {
  flex: none;
  padding: 2px 6px;
  border-radius: 4px;
  background: #1890ff;
  color: #ffffff;
  font-size: 11px;
  font-weight: 500;
}
.ddetail__vin-value {
  min-width: 0;
  color: #2d3033;
  font-family: 'DIN Alternate', 'Roboto Mono', Menlo, monospace;
  font-size: 18px;
  font-weight: 600;
  letter-spacing: 0.5px;
  overflow-wrap: anywhere;
}
.ddetail__order {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  margin-top: 10px;
  padding: 4px 8px;
  border-radius: 4px;
  background: #fafafa;
  color: #666666;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.ddetail__order em {
  color: #999999;
  font-size: 11px;
  font-style: normal;
}
.ddetail__route {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px dashed #eeeeee;
}
.ddetail__route-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.ddetail__route-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.ddetail__route-text em {
  color: #999999;
  font-size: 11px;
  font-style: normal;
}
.ddetail__route-text span {
  color: #2d3033;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.ddetail__route-contact {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  color: #666666;
  font-size: 12px;
  line-height: 1.6;
}
.ddetail__route-contact a {
  color: #1890ff;
  text-decoration: none;
  font-variant-numeric: tabular-nums;
}
.ddetail__pin {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin-top: 2px;
  border-radius: 4px;
  color: #ffffff;
  font-size: 11px;
  font-style: normal;
  font-weight: 500;
}
.ddetail__pin--from {
  background: #1890ff;
}
.ddetail__pin--to {
  background: #18a058;
}
.ddetail__route-line {
  width: 1px;
  height: 16px;
  margin: 4px 0 4px 11.5px;
  border-left: 1px dashed #d9d9d9;
}
.ddetail__card,
.ddetail__action {
  margin-top: 12px;
}
.ddetail__section-title {
  margin: 0 0 10px;
  color: #2d3033;
  font-size: 14px;
  font-weight: 600;
}
.ddetail__row,
.dvehicle__row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 8px 0;
  font-size: 13px;
}
.ddetail__row span,
.dvehicle__row span {
  flex: none;
  color: #666666;
}
.ddetail__row b,
.dvehicle__row b {
  min-width: 0;
  color: #2d3033;
  font-weight: 400;
  text-align: right;
  overflow-wrap: anywhere;
}
.ddetail__mono {
  font-family: 'DIN Alternate', 'Roboto Mono', Menlo, monospace;
  letter-spacing: 0.3px;
}
.ddetail__money {
  color: #f0a020 !important;
  font-family: 'DIN Alternate', 'Roboto Mono', Menlo, monospace;
  font-weight: 600 !important;
  font-variant-numeric: tabular-nums;
}
.ddetail__action-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.ddetail__action-step {
  padding: 3px 8px;
  border-radius: 4px;
  background: #e6f7ff;
  color: #1890ff;
  font-size: 11px;
  font-weight: 500;
}
.ddetail__action-name {
  color: #2d3033;
  font-size: 15px;
  font-weight: 600;
}
.ddetail__hint {
  margin: 10px 0 16px;
  color: #666666;
  font-size: 13px;
  line-height: 1.7;
}
.ddetail__cta {
  height: 44px;
  border-radius: 4px;
  font-size: 14px;
  font-weight: 400;
}
.ddetail__exception-button {
  height: 40px;
  margin-top: 10px;
  border-radius: 4px;
}
.ddetail__dev {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px dashed #d9d9d9;
  border-radius: 4px;
  background: #fafafa;
  color: #666666;
  font-size: 12px;
}
.ddetail__tabs {
  display: flex;
  gap: 24px;
  margin-bottom: 16px;
  border-bottom: 1px solid #eeeeee;
}
.ddetail__tab {
  position: relative;
  min-height: 36px;
  padding: 0 2px 10px;
  border: none;
  background: none;
  color: #666666;
  font-size: 14px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
}
.ddetail__tab:hover,
.ddetail__tab--active {
  color: #1890ff;
}
.ddetail__tab--active {
  font-weight: 500;
}
.ddetail__tab--active::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: -1px;
  left: 0;
  height: 2px;
  background: #1890ff;
}
.ddetail__toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  min-height: 36px;
  margin-top: 12px;
  padding: 10px 0 2px;
  border: none;
  border-top: 1px dashed #eeeeee;
  background: none;
  color: #1890ff;
  font-size: 12px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
}
.ddetail__toggle:hover {
  color: #087ae3;
}
.ddetail__toggle-arrow {
  width: 7px;
  height: 7px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(45deg) translateY(-1px);
  transition: transform 0.2s ease;
}
.ddetail__toggle-arrow--up {
  transform: rotate(225deg) translateY(-1px);
}
.dexception + .dexception {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid #eeeeee;
}
.dexception__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: #2d3033;
  font-size: 14px;
}
.dexception__status {
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
}
.dexception__status--pending {
  background: #fff7e6;
  color: #d48806;
}
.dexception__status--approved {
  background: #f6ffed;
  color: #389e0d;
}
.dexception__status--rejected {
  background: #fff1f0;
  color: #cf1322;
}
.dexception__meta {
  margin-top: 6px;
  color: #999999;
  font-size: 11px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.dexception__reason {
  margin: 12px 0;
  color: #2d3033;
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dexception__row {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 6px 0;
  color: #666666;
  font-size: 12px;
  line-height: 1.6;
}
.dexception__row b {
  color: #2d3033;
  font-weight: 500;
  text-align: right;
}
.dexception__attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-top: 10px;
}
.dexception__attachments a {
  color: #1890ff;
  font-size: 12px;
  text-decoration: none;
}
.dexception__review {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px dashed #eeeeee;
}
.dexception__comment {
  margin-top: 8px;
  color: #666666;
  font-size: 12px;
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dvehicle__block + .dvehicle__block {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px dashed #eeeeee;
}
.dvehicle__row {
  padding: 7px 0;
}
.ddetail__empty {
  padding: 28px 0;
  color: #999999;
  font-size: 12px;
  text-align: center;
}
.dlog {
  position: relative;
  display: flex;
  gap: 12px;
  padding-bottom: 16px;
}
.dlog:last-child {
  padding-bottom: 0;
}
.dlog::before {
  content: '';
  position: absolute;
  top: 16px;
  bottom: 0;
  left: 4.5px;
  width: 1px;
  background: #eeeeee;
}
.dlog:last-child::before {
  display: none;
}
.dlog__dot {
  position: relative;
  z-index: 1;
  flex: none;
  width: 10px;
  height: 10px;
  margin-top: 5px;
  border-radius: 50%;
  background: #1890ff;
  box-shadow: 0 0 0 3px rgba(24, 144, 255, 0.12);
}
.dlog__dot--CARRIER,
.dlog__dot--SQ {
  background: #f0a020;
  box-shadow: 0 0 0 3px rgba(240, 160, 32, 0.12);
}
.dlog__dot--DRIVER {
  background: #18a058;
  box-shadow: 0 0 0 3px rgba(24, 160, 88, 0.12);
}
.dlog__body {
  flex: 1;
  min-width: 0;
}
.dlog__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.dlog__title {
  color: #2d3033;
  font-size: 13px;
  font-weight: 500;
}
.dlog__time {
  flex: none;
  color: #999999;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.dlog__meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 5px;
  color: #999999;
  font-size: 11px;
}
.dlog__chip {
  padding: 2px 6px;
  border-radius: 4px;
  background: #e6f7ff;
  color: #1890ff;
  font-size: 10px;
  line-height: 1.6;
}
.dlog__chip--CARRIER,
.dlog__chip--SQ {
  background: #fff7e6;
  color: #d48806;
}
.dlog__chip--DRIVER {
  background: #f6ffed;
  color: #18a058;
}
.dlog__operator {
  min-width: 0;
  color: #999999;
  overflow-wrap: anywhere;
}
.dlog__remark {
  margin-top: 6px;
  color: #666666;
  font-size: 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.dlog__photos {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
  margin-top: 10px;
}
.dlog__photo {
  display: block;
  aspect-ratio: 1;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #f5f6fb;
  overflow: hidden;
}
.dlog__photo:focus-visible {
  outline: 2px solid #1890ff;
  outline-offset: 2px;
}
.dlog__photo img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.sheet {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  overscroll-behavior: contain;
}
.sheet__mask {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
}
.sheet__panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 440px;
  max-height: 100%;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #ffffff;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.12);
  overflow: hidden;
  animation: sheet-pop 0.18s ease-out;
}
@keyframes sheet-pop {
  from {
    transform: translateY(8px);
    opacity: 0;
  }
  to {
    transform: translateY(0);
    opacity: 1;
  }
}
.sheet__head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  border-bottom: 1px solid #eeeeee;
}
.sheet__title {
  color: #2d3033;
  font-size: 15px;
  font-weight: 600;
}
.sheet__close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: #666666;
  cursor: pointer;
  transition: color 0.15s ease, background-color 0.15s ease;
  touch-action: manipulation;
}
.sheet__close:hover {
  background: #f5f6fb;
  color: #1890ff;
}
.sheet__close svg {
  width: 16px;
  height: 16px;
}
.sheet__body {
  flex: 1;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 16px;
}
.sheet__label {
  margin: 16px 0 8px;
  color: #2d3033;
  font-size: 13px;
  font-weight: 500;
}
.sheet__label:first-child {
  margin-top: 0;
}
.sheet__label em {
  margin-left: 4px;
  color: #d03050;
  font-size: 11px;
  font-style: normal;
}
.sheet__plan {
  margin-bottom: 4px;
  padding: 12px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #f5f6fb;
  color: #666666;
  font-size: 13px;
  line-height: 1.6;
}
.sheet__plan b {
  color: #f0a020;
  font-family: 'DIN Alternate', 'Roboto Mono', Menlo, monospace;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.sheet__footer {
  flex: none;
  display: flex;
  gap: 12px;
  padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
  border-top: 1px solid #eeeeee;
}
.sheet__btn {
  flex: 1;
  min-width: 0;
  height: 42px;
  border-radius: 4px;
  font-size: 14px;
  font-weight: 400;
}
@media (prefers-reduced-motion: reduce) {
  .ddetail__toggle-arrow,
  .sheet__close {
    transition: none;
  }
  .sheet__panel {
    animation: none;
  }
}
</style>
