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

function parsePhotoList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((item) => String(item || '').trim()).filter(Boolean)
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed.map((item) => String(item || '').trim()).filter(Boolean)
    } catch {
      return []
    }
  }
  return []
}

const pickupPhotos = computed(() => parsePhotoList(task.value?.pickup_photos))
const arrivePhotos = computed(() => parsePhotoList(task.value?.arrive_photos))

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

/** 预计剩余时间文案。分钟数由后端按导航里程 / 日均 500km 折算后下发 */
function formatRemaining(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  const totalMinutes = Math.round(Number(value))
  if (!Number.isFinite(totalMinutes) || totalMinutes < 0) return null
  const days = Math.floor(totalMinutes / (24 * 60))
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return `约 ${days} 天 ${hours} 小时`
  if (hours > 0) return `约 ${hours} 小时 ${minutes} 分`
  return `约 ${minutes} 分`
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
          <DetailSection title="基础信息">
            <n-descriptions-item label="任务单号">{{ task.task_no }}</n-descriptions-item>
            <n-descriptions-item label="任务状态">
              <StatusTag type="task" :value="task.status" />
            </n-descriptions-item>
            <n-descriptions-item label="任务来源">
              {{ taskSourceLabel(task.task_source) }}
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
              <n-descriptions-item label="创建时间">
                {{ task.create_time ? datetime(task.create_time) : '-' }}
              </n-descriptions-item>
              <n-descriptions-item label="申请备注" :span="3">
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
              <n-descriptions-item label="创建时间">
                {{ task.create_time ? datetime(task.create_time) : '-' }}
              </n-descriptions-item>
              <n-descriptions-item v-if="isDelivery" label="客户预计提车时间">
                {{ task.customer_expected_pickup_time ? dateOnly(task.customer_expected_pickup_time) : '-' }}
              </n-descriptions-item>
              <n-descriptions-item label="备注" :span="3">
                <span class="pre-wrap">{{ task.remark || '-' }}</span>
              </n-descriptions-item>
            </template>
          </DetailSection>

          <!-- 车辆 / 物料明细 -->
          <DetailSection
            v-for="(vehicle, index) in vehicles"
            :key="vehicle.id ?? vehicle.vin"
            :title="isValidation ? (vehicles.length > 1 ? `车辆明细 ${index + 1}` : '车辆明细') : (vehicles.length > 1 ? `物料明细 ${index + 1}` : '物料明细')"
            :column="isTrial ? 2 : 3"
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
              <n-descriptions-item v-if="isDelivery" label="发运地点" :span="3">{{ vehicle.ship_location || '-' }}</n-descriptions-item>
            </template>
          </DetailSection>
          <DetailSection v-if="!vehicles.length" :title="isValidation ? '车辆明细' : '物料明细'">
            <n-descriptions-item :label="isValidation ? '车辆信息' : '物料信息'" :span="3">
              <span class="muted">{{ isValidation ? '暂无车辆明细' : '暂无物料明细' }}</span>
            </n-descriptions-item>
          </DetailSection>

          <!-- 发运信息 -->
          <DetailSection title="发运信息">
            <n-descriptions-item v-if="isDelivery" label="生产工厂">{{ task.factory || '-' }}</n-descriptions-item>
            <n-descriptions-item v-if="isDelivery" label="发运方式">{{ task.ship_method || '-' }}</n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '发货省市区' : '提车地区'">{{ task.pickup_area || '-' }}</n-descriptions-item>
            <n-descriptions-item v-if="!isTrial || task.pickup_contact" :label="isValidation ? '发货联系人' : '提车联系人'">{{ task.pickup_contact || '-' }}</n-descriptions-item>
            <n-descriptions-item v-if="!isTrial || task.pickup_phone" :label="isValidation ? '发货人联系方式' : '提车联系电话'">
              {{ task.pickup_phone ? formatPhone(task.pickup_phone) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '发货详细地址' : '提车详细地址'" :span="3">
              {{ task.pickup_address || '-' }}
            </n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '收货省市区' : '交付地区'">{{ task.delivery_area || '-' }}</n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '收货联系人' : '接车联系人'">{{ task.receiver_name || '-' }}</n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '收货人联系方式' : '接车联系人电话'">
              {{ task.receiver_phone ? formatPhone(task.receiver_phone) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '收货详细地址' : '交付详细地址'" :span="3">
              {{ task.delivery_address || '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="预测到达时间">
              {{ task.predicted_arrive_time ? datetime(task.predicted_arrive_time) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="准点情况">
              <StatusTag type="timeliness" :value="task.timeliness" />
            </n-descriptions-item>
            <n-descriptions-item label="预计剩余时间">
              {{ task.status === 'ARRIVED' || task.status === 'FINISHED' ? '已到达' : (formatRemaining(task.remaining_minutes) || '-') }}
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
            <n-descriptions-item label="延期时间">
              {{ formatDelay(task.delay_minutes) || '-' }}
            </n-descriptions-item>
            <n-descriptions-item v-if="!isValidation" label="上游计划里程">
              {{ task.task_source === 'MANUAL' || !hasValue(task.mileage) ? '-' : `${task.mileage} km` }}
            </n-descriptions-item>
            <n-descriptions-item v-if="!isValidation" label="上游计划运费">
              {{ task.task_source === 'MANUAL' || !hasValue(task.crm_plan_freight) ? '-' : `¥${Number(task.crm_plan_freight).toFixed(2)}` }}
            </n-descriptions-item>
            <n-descriptions-item label="STP测算里程">
              {{ hasValue(task.route_mileage) ? `${task.route_mileage} km` : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="系统测算运费">
              {{ hasValue(task.plan_freight) ? `¥${Number(task.plan_freight).toFixed(2)}` : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="实际里程">
              {{ hasValue(task.actual_mileage) ? `${task.actual_mileage} km` : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="实际终点" :span="3">
              {{ task.actual_end_address || '-' }}
            </n-descriptions-item>
            <n-descriptions-item v-if="pickupPhotos.length" label="提车照片" :span="3">
              <n-image-group>
                <div class="detail-photos">
                  <n-image
                    v-for="(url, idx) in pickupPhotos"
                    :key="`pickup-${idx}-${url}`"
                    :src="url"
                    :width="68"
                    :height="68"
                    object-fit="cover"
                  />
                </div>
              </n-image-group>
            </n-descriptions-item>
            <n-descriptions-item v-if="arrivePhotos.length" label="到达照片" :span="3">
              <n-image-group>
                <div class="detail-photos">
                  <n-image
                    v-for="(url, idx) in arrivePhotos"
                    :key="`arrive-${idx}-${url}`"
                    :src="url"
                    :width="68"
                    :height="68"
                    object-fit="cover"
                  />
                </div>
              </n-image-group>
            </n-descriptions-item>
          </DetailSection>

          <!-- 承运信息 -->
          <DetailSection title="承运信息" :label-style="{ width: '136px', background: '#f7f8fa', whiteSpace: 'nowrap' }">
            <n-descriptions-item :label="isValidation ? '承运公司' : '承运商'">
              <span v-if="task.carrier_name">
                {{ task.carrier_name }}<template v-if="task.carrier_code">（{{ task.carrier_code }}）</template>
              </span>
              <span v-else>-</span>
            </n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '运单号' : '承运单号'">{{ task.transport_no || '-' }}</n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '司机预计提车时间' : '司机计划提车日期'">
              {{ task.plan_pickup_date ? dateOnly(task.plan_pickup_date) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '驾驶员姓名' : '司机'">{{ task.driver_name || '-' }}</n-descriptions-item>
            <n-descriptions-item v-if="isValidation || task.driver_license_no" label="驾驶证编号">
              {{ task.driver_license_no || '-' }}
            </n-descriptions-item>
            <n-descriptions-item :label="isValidation ? '驾驶员联系方式' : '司机电话'">
              {{ task.driver_phone ? formatPhone(task.driver_phone) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item
              v-if="(isValidation && Number(task.transport_mode) === 2) || task.carrier_plate_no"
              label="托运车牌号"
              :span="3"
            >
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

.detail-photos {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.detail-photos :deep(img) {
  border-radius: 4px;
  cursor: pointer;
}
</style>
