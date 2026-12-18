<script setup lang="ts">
/**
 * 任务详情抽屉（契约 5.4 / PRD 3.③⑦）
 *
 * 分区：基础信息（含 CRM 备注）/ 物料明细（一车一单单车明细 + 运费）/
 *       发运信息 / 承运信息 /
 *       运输日志轴（status_log）
 *
 * 说明：基础信息/物料明细/发运信息/承运信息用公共 DetailSection；
 *       运输日志轴单独组件，采用与 DetailSection 一致的分区头样式承载。
 */
import { computed, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import DetailSection from '@/components/DetailSection.vue'
import StatusTag from '@/components/StatusTag.vue'
import TransportLogAxis from './TransportLogAxis.vue'
import { getShippingTask } from '@/services/tasks'
import { dateOnly, datetime, formatPhone } from '@/utils/format'
import { planDisplayKm } from '@/utils/planMileage'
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
  detail.value = null
  try {
    const data = await getShippingTask(id)
    if (current !== reqId) return
    detail.value = data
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
const isTrial = computed(() => task.value?.task_type === 'TRIAL')
const isValidation = computed(() => task.value?.task_type === 'VALIDATION')
const isDelivery = computed(() => !isTrial.value && !isValidation.value)

function taskSourceLabel(source?: string | null): string {
  if (source === 'MANUAL') return '手工创建'
  if (source === 'VDM') return 'VDM 下发'
  return 'CRM 下发'
}

function taskTypeLabel(type?: string | null): string {
  if (type === 'TRIAL') return '试用车'
  if (type === 'VALIDATION') return '验证车'
  return '整车销售'
}

function taskTypeTagType(type?: string | null): 'warning' | 'success' | 'info' {
  if (type === 'TRIAL') return 'warning'
  if (type === 'VALIDATION') return 'success'
  return 'info'
}

function transportModeLabel(t: TaskHeadExt): string {
  if (Number(t.transport_mode) === 1) return '人工驾送'
  if (Number(t.transport_mode) === 2) return '物流托运'
  return t.ship_method || '-'
}

/** 金额/里程等数值字段的空值判断（DECIMAL 可能以字符串返回） */
function hasValue(value: unknown): boolean {
  return value !== null && value !== undefined && value !== ''
}

function formatKm(value: unknown): string {
  if (!hasValue(value)) return '-'
  const num = Number(value)
  return Number.isFinite(num) ? `${num.toFixed(2)} km` : '-'
}

function formatMoney(value: unknown): string {
  if (!hasValue(value)) return '-'
  const num = Number(value)
  return Number.isFinite(num) ? `¥${num.toFixed(2)}` : '-'
}

/** 预计剩余时间文案：向上取整到整小时，折算为 X天X小时 */
function formatRemaining(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  const totalMinutes = Number(value)
  if (!Number.isFinite(totalMinutes) || totalMinutes < 0) return null
  const totalHours = Math.ceil(totalMinutes / 60)
  const days = Math.floor(totalHours / 24)
  const hours = totalHours % 24
  if (days > 0) return `${days}天${hours}小时`
  return `${hours}小时`
}

/** 预测到达时间展示：精确到整点 YYYY-MM-DD HH:00 */
function formatPredictedHour(value: string | null | undefined): string {
  if (!value) return '-'
  const formatted = datetime(value)
  return formatted && formatted !== '-' ? `${formatted.slice(0, 13)}:00` : '-'
}

/** 延期时间文案。未延期后端不记，这里显示 - */
function formatDelay(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  const totalMinutes = Math.round(Number(value))
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return null
  const days = Math.floor(totalMinutes / (24 * 60))
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60)
  const minutes = totalMinutes % 60
  const parts: string[] = []
  if (days > 0) parts.push(`${days} 天`)
  if (hours > 0) parts.push(`${hours} 小时`)
  if (minutes > 0 || !parts.length) parts.push(`${minutes} 分`)
  return parts.join(' ')
}

/** 派单备注、取消记录不在详情展示：取消原因与操作人以运输日志轴为准 */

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
          <DetailSection title="基础信息" :column="2">
            <n-descriptions-item label="任务单号">{{ task.task_no }}</n-descriptions-item>
            <n-descriptions-item label="任务状态">
              <StatusTag type="task" :value="task.status" />
            </n-descriptions-item>
            <n-descriptions-item label="任务来源">
              <n-tag size="small" :bordered="false" :type="task.task_source === 'MANUAL' ? 'info' : 'default'">
                {{ taskSourceLabel(task.task_source) }}
              </n-tag>
            </n-descriptions-item>
            <n-descriptions-item label="业务类型">
              <n-tag size="small" :bordered="false" :type="taskTypeTagType(task.task_type)">
                {{ taskTypeLabel(task.task_type) }}
              </n-tag>
            </n-descriptions-item>
            <n-descriptions-item v-if="isDelivery" label="电子签策略">
              {{ Number(task.need_esign) === 0 ? '免创建电子签' : '提车触发 CRM 建签' }}
            </n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '申请单号' : '发运申请单号'">{{ task.apply_no || '-' }}</n-descriptions-item>
            <template v-if="isValidation">
              <n-descriptions-item label="申请时间">{{ task.apply_time ? datetime(task.apply_time) : '-' }}</n-descriptions-item>
              <n-descriptions-item label="申请人">{{ task.applicant_name || '-' }}</n-descriptions-item>
              <n-descriptions-item label="申请人ID">{{ task.applicant_id || '-' }}</n-descriptions-item>
              <n-descriptions-item label="预计运送日期">
                {{ task.customer_expected_pickup_time ? dateOnly(task.customer_expected_pickup_time) : '-' }}
              </n-descriptions-item>
              <n-descriptions-item label="运送方式">{{ transportModeLabel(task) }}</n-descriptions-item>
              <n-descriptions-item label="创建时间" :span="2">
                {{ task.create_time ? datetime(task.create_time) : '-' }}
              </n-descriptions-item>
              <n-descriptions-item label="申请备注" :span="2">
                <span class="pre-wrap">{{ task.remark || '-' }}</span>
              </n-descriptions-item>
            </template>
            <template v-else>
              <n-descriptions-item :label="isTrial ? '试用客户' : '客户名称（合同主体）'">{{ task.customer_name || '-' }}</n-descriptions-item>
              <n-descriptions-item v-if="isDelivery" label="大区">{{ task.region || '-' }}</n-descriptions-item>
              <n-descriptions-item v-if="isDelivery" label="销售人员姓名">{{ task.sales_person || '-' }}</n-descriptions-item>
              <n-descriptions-item v-if="isDelivery" label="销售人员联系方式">
                {{ task.sales_phone ? formatPhone(task.sales_phone) : '-' }}
              </n-descriptions-item>
              <n-descriptions-item label="创建时间" :span="isTrial ? 2 : 1">
                {{ task.create_time ? datetime(task.create_time) : '-' }}
              </n-descriptions-item>
              <n-descriptions-item v-if="isDelivery" label="客户预计提车时间">
                {{ task.customer_expected_pickup_time ? dateOnly(task.customer_expected_pickup_time) : '-' }}
              </n-descriptions-item>
              <n-descriptions-item label="备注" :span="2">
                <span class="pre-wrap">{{ task.remark || '-' }}</span>
              </n-descriptions-item>
            </template>
          </DetailSection>

          <!-- 车辆 / 物料明细 -->
          <DetailSection
            v-for="(vehicle, index) in vehicles"
            :key="vehicle.id ?? vehicle.vin"
            :title="isValidation ? (vehicles.length > 1 ? `车辆明细 ${index + 1}` : '车辆明细') : (vehicles.length > 1 ? `物料明细 ${index + 1}` : '物料明细')"
            :column="2"
          >
            <template v-if="isValidation">
              <n-descriptions-item label="内部车辆VIN码">{{ vehicle.vin || '-' }}</n-descriptions-item>
              <n-descriptions-item label="内部编号">{{ vehicle.internal_no || '-' }}</n-descriptions-item>
              <n-descriptions-item label="车辆形态">{{ vehicle.vehicle_form || '-' }}</n-descriptions-item>
              <n-descriptions-item label="当前仓库">{{ vehicle.current_warehouse || '-' }}</n-descriptions-item>
              <n-descriptions-item label="当前车辆负责人">{{ vehicle.vehicle_owner || '-' }}</n-descriptions-item>
              <n-descriptions-item label="当前车辆状态">{{ vehicle.vehicle_status || '-' }}</n-descriptions-item>
            </template>
            <template v-else>
              <n-descriptions-item label="VIN">{{ vehicle.vin || '-' }}</n-descriptions-item>
              <n-descriptions-item v-if="isTrial || vehicle.plate_no" label="车牌号">{{ vehicle.plate_no || '-' }}</n-descriptions-item>
              <n-descriptions-item v-if="isDelivery" label="车型">{{ vehicle.vehicle_model || '-' }}</n-descriptions-item>
              <n-descriptions-item v-if="isDelivery" label="发动机配置">{{ vehicle.engine_config || '-' }}</n-descriptions-item>
              <n-descriptions-item v-if="isDelivery" label="驾驶室类型">{{ vehicle.cabin_type || '-' }}</n-descriptions-item>
              <n-descriptions-item v-if="isDelivery" label="订单号">{{ vehicle.order_no || '-' }}</n-descriptions-item>
              <n-descriptions-item v-if="isDelivery" label="报单号">{{ vehicle.report_no || '-' }}</n-descriptions-item>
              <n-descriptions-item v-if="isDelivery" label="发运地点" :span="2">{{ vehicle.ship_location || '-' }}</n-descriptions-item>
            </template>
          </DetailSection>
          <DetailSection v-if="!vehicles.length" :title="isValidation ? '车辆明细' : '物料明细'" :column="2">
            <n-descriptions-item :label="isValidation ? '车辆信息' : '物料信息'" :span="2">
              <span class="muted">{{ isValidation ? '暂无车辆明细' : '暂无物料明细' }}</span>
            </n-descriptions-item>
          </DetailSection>

          <!-- 发运信息 -->
          <DetailSection title="发运信息" :column="2">
            <n-descriptions-item v-if="isDelivery" label="生产工厂">{{ task.factory || '-' }}</n-descriptions-item>
            <n-descriptions-item v-if="isDelivery" label="发运方式">{{ task.ship_method || '-' }}</n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '发货联系人' : '提车联系人'">{{ task.pickup_contact || '-' }}</n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '发货人联系方式' : '提车联系电话'">
              {{ task.pickup_phone ? formatPhone(task.pickup_phone) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '发货省市区' : '提车地区'" :span="2">{{ task.pickup_area || '-' }}</n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '发货详细地址' : '提车详细地址'" :span="2">
              {{ task.pickup_address || '-' }}
            </n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '收货联系人' : '接车联系人'">{{ task.receiver_name || '-' }}</n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '收货人联系方式' : '接车联系人电话'">
              {{ task.receiver_phone ? formatPhone(task.receiver_phone) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '收货省市区' : '交付地区'" :span="2">{{ task.delivery_area || '-' }}</n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '收货详细地址' : '交付详细地址'" :span="2">
              {{ task.delivery_address || '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="预测到达时间">
              {{ formatPredictedHour(task.predicted_arrive_time) }}
            </n-descriptions-item>
            <n-descriptions-item label="准点情况">
              <StatusTag type="timeliness" :value="task.timeliness" />
            </n-descriptions-item>
            <n-descriptions-item label="预计剩余时间">
              {{
                task.status === 'ARRIVED' || task.status === 'FINISHED'
                  ? '已到达'
                  : task.status === 'ABNORMAL_END'
                    ? '已异常结束'
                    : (formatRemaining(task.remaining_minutes) || '-')
              }}
            </n-descriptions-item>
            <n-descriptions-item label="司机提车时间">
              {{ task.ship_time ? datetime(task.ship_time) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item v-if="isDelivery" label="出库时间">
              {{ task.outbound_date ? datetime(task.outbound_date) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="到达时间">
              {{ task.arrive_time ? datetime(task.arrive_time) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="完结时间">
              {{ task.finish_time ? datetime(task.finish_time) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="取消时间">
              {{ task.cancel_time ? datetime(task.cancel_time) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="延期时间" :span="isDelivery && !(task.abnormal_end_time || task.status === 'ABNORMAL_END') ? 2 : 1">
              {{ formatDelay(task.delay_minutes) || '-' }}
            </n-descriptions-item>
            <n-descriptions-item v-if="task.abnormal_end_time || task.status === 'ABNORMAL_END'" label="异常结束时间" :span="isDelivery ? 1 : 2">
              {{ task.abnormal_end_time ? datetime(task.abnormal_end_time) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item v-if="task.abnormal_end_reason || task.status === 'TERMINATING' || task.status === 'ABNORMAL_END'" label="异常结束原因" :span="2">
              <span class="pre-wrap">{{ task.abnormal_end_reason || '-' }}</span>
            </n-descriptions-item>
            <n-descriptions-item v-if="!isValidation" label="上游计划里程">
              {{ task.task_source === 'MANUAL' ? '-' : formatKm(task.mileage) }}
            </n-descriptions-item>
            <n-descriptions-item v-if="!isValidation" label="上游计划运费">
              {{ task.task_source === 'MANUAL' ? '-' : formatMoney(task.crm_plan_freight) }}
            </n-descriptions-item>
            <n-descriptions-item label="系统里程">
              {{ formatKm(planDisplayKm(task)) }}
            </n-descriptions-item>
            <n-descriptions-item label="系统运费">
              {{ formatMoney(task.plan_freight) }}
            </n-descriptions-item>
            <n-descriptions-item label="实测里程">
              {{ formatKm(task.actual_mileage) }}
            </n-descriptions-item>
            <n-descriptions-item label="实测运费">
              {{ formatMoney(task.actual_calc_freight) }}
            </n-descriptions-item>
            <n-descriptions-item label="承运商申报里程">
              {{ formatKm(task.carrier_reported_mileage) }}
            </n-descriptions-item>
            <n-descriptions-item label="承运商申报运费">
              {{ formatMoney(task.carrier_reported_freight) }}
            </n-descriptions-item>
            <n-descriptions-item label="结算运费" :span="2">
              {{ formatMoney(task.actual_freight) }}
            </n-descriptions-item>
            <n-descriptions-item label="实际终点" :span="2">
              {{ task.actual_end_address || '-' }}
            </n-descriptions-item>
          </DetailSection>

          <!-- 承运信息 -->
          <DetailSection title="承运信息" :column="2">
            <n-descriptions-item label="承运商">
              <span v-if="task.carrier_name">
                {{ task.carrier_name }}<template v-if="task.carrier_code">（{{ task.carrier_code }}）</template>
              </span>
              <span v-else>-</span>
            </n-descriptions-item>
            <n-descriptions-item label="承运单号">{{ task.transport_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="司机">{{ task.driver_name || '-' }}</n-descriptions-item>
            <n-descriptions-item label="司机电话">
              {{ task.driver_phone ? formatPhone(task.driver_phone) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="司机计划提车日期" :span="isValidation || task.carrier_plate_no ? 1 : 2">
              {{ task.plan_pickup_date ? dateOnly(task.plan_pickup_date) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item v-if="isValidation || task.carrier_plate_no" label="车牌号">
              {{ task.carrier_plate_no || '-' }}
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
</style>
