<script setup lang="ts">
/**
 * 任务详情抽屉（契约 5.4 / PRD 3.③⑦）
 *
 * 分区：基础信息（含 CRM 备注）/ 物料明细（一车一单单车明细 + 运费）/
 *       发运信息 / 承运信息（派单备注 + 取消记录）/
 *       运输日志轴（status_log）
 *
 * 说明：基础信息/物料明细/发运信息/承运信息用公共 DetailSection；
 *       运输日志轴单独组件，采用与 DetailSection 一致的分区头样式承载。
 */
import { computed, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import DetailSection from '@/components/DetailSection.vue'
import MoneyText from '@/components/MoneyText.vue'
import StatusTag from '@/components/StatusTag.vue'
import TransportLogAxis from './TransportLogAxis.vue'
import { getShippingTask } from '@/services/tasks'
import { fetchRemainingKm } from '@/lib/amapRoute'
import { dateOnly, datetime, formatPhone, parseDate } from '@/utils/format'
import type {
  ShippingTask,
  ShippingTaskDetail,
  ShippingTaskVehicle,
  TaskStatusLog,
} from '@/types/api'
import { describeApiError } from './shared'

/**
 * 详情 head 扩展：后端详情 SQL 返回 c.carrier_code，
 * types/api.ts 的 ShippingTask 未声明，本地扩展承接（不修改公共类型）。
 */
interface TaskHeadExt extends ShippingTask {
  carrier_code?: string | null
  /** 终点坐标（后端详情返回 t.*，公共类型未声明），用于计算剩余导航里程 */
  end_longitude?: number | string | null
  end_latitude?: number | string | null
}

const props = defineProps<{
  show: boolean
  taskId: number | null
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
}>()

const message = useMessage()

// ---------------- 加载 ----------------
const loading = ref(false)
const loadError = ref('')
const detail = ref<ShippingTaskDetail | null>(null)
let reqId = 0

async function loadDetail() {
  const id = props.taskId
  if (!id) return
  const current = ++reqId
  loading.value = true
  loadError.value = ''
  try {
    const data = await getShippingTask(id)
    if (current !== reqId) return
    detail.value = data
    void loadRemainingRoute()
  } catch (error) {
    if (current !== reqId) return
    detail.value = null
    loadError.value = describeApiError(error).message
  } finally {
    if (current === reqId) loading.value = false
  }
}

watch(
  () => [props.show, props.taskId],
  ([visible]) => {
    if (visible) loadDetail()
  },
)

function close() {
  emit('update:show', false)
}

// ---------------- 展示数据 ----------------
const task = computed<TaskHeadExt | null>(() => (detail.value?.task ?? null) as TaskHeadExt | null)
const vehicles = computed<ShippingTaskVehicle[]>(() => detail.value?.vehicles ?? [])
const statusLogs = computed<TaskStatusLog[]>(() => detail.value?.statusLogs ?? [])

/** 金额/里程等数值字段的空值判断（DECIMAL 可能以字符串返回） */
function hasValue(value: unknown): boolean {
  return value !== null && value !== undefined && value !== ''
}

/**
 * 预测到达时间：运单同步（任务创建）+ 24h 视作出库转在途，再按司机日均 500km 折算在途时长
 * 预测到达 = 运单同步时间 + 24h + 里程 / 500 * 24h
 */
const TRANSIT_START_HOURS = 24
const DAILY_MILEAGE = 500
const HOUR_MS = 60 * 60 * 1000

const predictedArriveTime = computed<Date | null>(() => {
  const base = parseDate(task.value?.create_time)
  const mileage = Number(task.value?.mileage)
  if (!base || !Number.isFinite(mileage) || mileage <= 0) return null
  const hours = TRANSIT_START_HOURS + (mileage / DAILY_MILEAGE) * 24
  const arrival = new Date(base.getTime() + hours * HOUR_MS)
  arrival.setSeconds(0, 0)
  return arrival
})

/**
 * 预计剩余时间：高德驾车路线算出最近上报点 → 终点的导航距离（非直线距离），
 * 再按司机日均 500km 折算；无轨迹点、取不到终点或已完结时为 -
 */
const remainingKm = ref<number | null>(null)
const lastTrack = computed(() => {
  const list = detail.value?.tracks ?? []
  return list.length ? list[list.length - 1] : null
})

/** 剩余时长文案：按日均里程折算，超过 1 天显示「X 天 Y 小时」 */
const remainingTimeText = computed(() => {
  if (remainingKm.value === null) return null
  const totalMinutes = Math.max(0, Math.round((remainingKm.value / DAILY_MILEAGE) * 24 * 60))
  const days = Math.floor(totalMinutes / (24 * 60))
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return `约 ${days} 天 ${hours} 小时`
  if (hours > 0) return `约 ${hours} 小时 ${minutes} 分`
  return `约 ${minutes} 分`
})

let routeReqId = 0

/** 计算剩余导航距离；取不到时保持 -，不影响详情其它内容 */
async function loadRemainingRoute() {
  const current = ++routeReqId
  remainingKm.value = null
  const t = task.value
  if (!t) return
  const km = await fetchRemainingKm({ ...t, lastTrack: lastTrack.value })
  if (current !== routeReqId) return
  remainingKm.value = km
}

/** 派单备注：取最近一次派单/改派记录的 remark（契约：派单备注存 dispatch_record.remark） */
const dispatchRemark = computed(() => {
  const records = detail.value?.dispatchRecords ?? []
  const hit = [...records].reverse().find((r) => r.action === 'DISPATCH' || r.action === 'REASSIGN')
  return hit?.remark || ''
})

/** 取消记录：CRM 取消 + STP 取消派单记录（含当时承运商） */
const cancelRecords = computed<string[]>(() => {
  const list: string[] = []
  const t = task.value
  if (t?.cancel_reason) {
    list.push(`${t.cancel_time ? `${datetime(t.cancel_time)} ` : ''}CRM 取消：${t.cancel_reason}`)
  }
  for (const record of detail.value?.dispatchRecords ?? []) {
    if (record.action !== 'CANCEL_DISPATCH') continue
    const time = record.dispatch_time ? `${datetime(record.dispatch_time)} ` : ''
    const carrier = record.carrier_name ? `（承运商：${record.carrier_name}）` : ''
    const text = [record.cancel_reason, record.remark].filter(Boolean).join('——')
    list.push(`${time}取消派单${carrier}：${text}`)
  }
  return list
})

</script>

<template>
  <n-drawer
    :show="show"
    :width="'min(860px, 94vw)'"
    placement="right"
    @update:show="(value: boolean) => emit('update:show', value)"
  >
    <n-drawer-content
      :title="`任务详情 · ${task?.task_no ?? ''}`"
      closable
      :native-scrollbar="false"
    >
      <!-- 加载失败 -->
      <div v-if="!loading && loadError" class="drawer-error">
        <n-empty description="详情加载失败">
          <template #extra>
            <div class="drawer-error__text">{{ loadError }}</div>
            <n-button size="small" type="primary" @click="loadDetail">重试</n-button>
          </template>
        </n-empty>
      </div>

      <n-spin v-else :show="loading">
        <div v-if="task" class="drawer-body">
          <!-- 基础信息 -->
          <DetailSection title="基础信息">
            <n-descriptions-item label="任务单号">{{ task.task_no }}</n-descriptions-item>
            <n-descriptions-item label="任务状态">
              <StatusTag type="task" :value="task.status" />
            </n-descriptions-item>
            <n-descriptions-item label="订单号">{{ task.order_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="发运申请单号">{{ task.apply_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="客户名称（合同主体）">{{ task.customer_name || '-' }}</n-descriptions-item>
            <n-descriptions-item label="大区">{{ task.region || '-' }}</n-descriptions-item>
            <n-descriptions-item label="销售人员姓名">{{ task.sales_person || '-' }}</n-descriptions-item>
            <n-descriptions-item label="销售人员联系方式">
              {{ task.sales_phone ? formatPhone(task.sales_phone) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="创建人">{{ task.create_name || '-' }}</n-descriptions-item>
            <n-descriptions-item label="创建时间">
              {{ task.create_time ? datetime(task.create_time) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="客户预计提车时间">
              {{ task.customer_expected_pickup_time ? dateOnly(task.customer_expected_pickup_time) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="备注" :span="3">
              <span class="pre-wrap">{{ task.remark || '-' }}</span>
            </n-descriptions-item>
          </DetailSection>

          <!-- 物料明细 -->
          <DetailSection
            v-for="(vehicle, index) in vehicles"
            :key="vehicle.id ?? vehicle.vin"
            :title="vehicles.length > 1 ? `物料明细 ${index + 1}` : '物料明细'"
          >
            <n-descriptions-item label="VIN">{{ vehicle.vin || '-' }}</n-descriptions-item>
            <n-descriptions-item label="车型">{{ vehicle.vehicle_model || '-' }}</n-descriptions-item>
            <n-descriptions-item label="发动机配置">{{ vehicle.engine_config || '-' }}</n-descriptions-item>
            <n-descriptions-item label="驾驶室类型">{{ vehicle.cabin_type || '-' }}</n-descriptions-item>
            <n-descriptions-item label="订单号">{{ vehicle.order_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="报单号">{{ vehicle.report_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="发运地点">{{ vehicle.ship_location || '-' }}</n-descriptions-item>
          </DetailSection>
          <DetailSection v-if="!vehicles.length" title="物料明细">
            <n-descriptions-item label="物料信息" :span="3">
              <span class="muted">暂无物料明细</span>
            </n-descriptions-item>
          </DetailSection>

          <!-- 发运信息 -->
          <DetailSection title="发运信息">
            <n-descriptions-item label="生产工厂">{{ task.factory || '-' }}</n-descriptions-item>
            <n-descriptions-item label="发运地点">{{ task.storage_location || '-' }}</n-descriptions-item>
            <n-descriptions-item label="发运方式">{{ task.ship_method || '-' }}</n-descriptions-item>
            <n-descriptions-item label="提车地区">{{ task.pickup_area || '-' }}</n-descriptions-item>
            <n-descriptions-item label="提车联系人">{{ task.pickup_contact || '-' }}</n-descriptions-item>
            <n-descriptions-item label="提车联系电话">
              {{ task.pickup_phone ? formatPhone(task.pickup_phone) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="提车详细地址" :span="3">
              {{ task.pickup_address || '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="交付地区">{{ task.delivery_area || '-' }}</n-descriptions-item>
            <n-descriptions-item label="接车联系人">{{ task.receiver_name || '-' }}</n-descriptions-item>
            <n-descriptions-item label="接车联系人电话">
              {{ task.receiver_phone ? formatPhone(task.receiver_phone) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="交付详细地址" :span="3">
              {{ task.delivery_address || '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="预测到达时间">
              {{ predictedArriveTime ? datetime(predictedArriveTime) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="预计剩余时间">
              {{ remainingTimeText || '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="司机提车时间">
              {{ task.ship_time ? datetime(task.ship_time) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="出库时间">
              {{ task.outbound_date ? datetime(task.outbound_date) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="到达时间">
              {{ task.arrive_time ? datetime(task.arrive_time) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="里程">
              {{ hasValue(task.mileage) ? `${task.mileage} km` : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="计划运费">
              <MoneyText :value="task.plan_freight" prefix="¥" bold />
            </n-descriptions-item>
            <n-descriptions-item label="实际运费">
              <MoneyText :value="task.actual_freight" prefix="¥" bold />
            </n-descriptions-item>
          </DetailSection>

          <!-- 承运信息 -->
          <DetailSection title="承运信息">
            <n-descriptions-item label="承运商">
              <span v-if="task.carrier_name">
                {{ task.carrier_name }}<template v-if="task.carrier_code">（{{ task.carrier_code }}）</template>
              </span>
              <span v-else>-</span>
            </n-descriptions-item>
            <n-descriptions-item label="司机">{{ task.driver_name || '-' }}</n-descriptions-item>
            <n-descriptions-item label="司机电话">
              {{ task.driver_phone ? formatPhone(task.driver_phone) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="承运单号">{{ task.transport_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="计划提车日期">
              {{ task.plan_pickup_date ? dateOnly(task.plan_pickup_date) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="承运商预计到达时间">
              {{ task.estimated_arrive_time ? datetime(task.estimated_arrive_time) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="派单备注" :span="3">
              <span class="pre-wrap">{{ dispatchRemark || '-' }}</span>
            </n-descriptions-item>
            <n-descriptions-item v-if="cancelRecords.length" label="取消记录" :span="3">
              <div class="cancel-records">
                <div v-for="(item, index) in cancelRecords" :key="index" class="cancel-records__item">
                  {{ item }}
                </div>
              </div>
            </n-descriptions-item>
          </DetailSection>

          <TransportLogAxis :logs="statusLogs" :carrier-name="task?.carrier_name" />

        </div>
      </n-spin>
    </n-drawer-content>
  </n-drawer>
</template>

<style scoped>
.drawer-body {
  min-width: 0;
  padding-right: 4px;
}

.drawer-error {
  padding: 80px 0;
}

.drawer-error__text {
  margin-bottom: 12px;
  font-size: 14px;
  color: #666666;
}

.muted {
  color: #999999;
}

.pre-wrap {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.cancel-records {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cancel-records__item {
  overflow-wrap: anywhere;
  line-height: 1.6;
}
</style>
