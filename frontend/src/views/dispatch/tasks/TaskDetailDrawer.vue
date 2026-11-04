<script setup lang="ts">
/**
 * 任务详情抽屉（契约 5.4 / PRD 3.③⑦）
 *
 * 分区：基础信息（含 CRM 备注）/ 物料明细（一车一单单车明细 + 仓库库位 + 运费）/
 *       发运信息（未回传节点显示「待回传」灰字）/ 承运信息（派单备注 + 取消记录）/
 *       运输日志轴（status_log）
 *
 * 说明：基础信息/发运信息/承运信息用公共 DetailSection；
 *       车辆信息含表格，运输日志轴单独组件，
 *       采用与 DetailSection 一致的分区头样式承载（NDescriptions 插槽仅接受 NDescriptionsItem）。
 */
import { computed, h, ref, watch } from 'vue'
import type { DataTableColumns } from 'naive-ui'
import { useMessage } from 'naive-ui'
import DetailSection from '@/components/DetailSection.vue'
import MoneyText from '@/components/MoneyText.vue'
import StatusTag from '@/components/StatusTag.vue'
import TransportLogAxis from './TransportLogAxis.vue'
import { getShippingTask } from '@/services/tasks'
import {dateOnly, datetime, formatPhone} from '@/utils/format'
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

// ---------------- 物料明细表 ----------------
const vehicleColumns: DataTableColumns<ShippingTaskVehicle> = [
  {
    title: 'VIN',
    key: 'vin',
    width: 190,
    ellipsis: { tooltip: true },
    render: (row) => row.vin || '-',
  },
  { title: '车型', key: 'vehicle_model', width: 110, render: (row) => row.vehicle_model || '-' },
  {
    title: '发动机配置',
    key: 'engine_config',
    width: 110,
    render: (row) => row.engine_config || '-',
  },
  {
    title: '驾驶室类型',
    key: 'cabin_type',
    width: 110,
    render: (row) => row.cabin_type || '-',
  },
  { title: '订单号', key: 'order_no', width: 130, render: (row) => row.order_no || '-' },
  { title: '报单号', key: 'report_no', width: 130, render: (row) => row.report_no || '-' },
  {
    title: '发运地点',
    key: 'ship_location',
    width: 130,
    render: (row) => row.ship_location || '-',
  },
  {
    title: '计划运费',
    key: 'plan_freight',
    width: 100,
    align: 'right',
    render: (row) => h(MoneyText, { value: row.plan_freight, prefix: '¥' }),
  },
  {
    title: '实际运费',
    key: 'actual_freight',
    width: 110,
    align: 'right',
    render: (row) =>
      row.actual_freight !== null && row.actual_freight !== undefined && row.actual_freight !== ''
        ? h(MoneyText, { value: row.actual_freight, prefix: '¥' })
        : h('span', { style: 'color:#999999' }, '到达后回填'),
  },
]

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
            <n-descriptions-item label="创建日期">
              {{ task.create_time ? dateOnly(task.create_time) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="备注" :span="3">
              <span class="pre-wrap">{{ task.remark || '-' }}</span>
            </n-descriptions-item>
          </DetailSection>

          <!-- 物料明细：仓库/库位与运费已并入发运信息，此处只保留多物料清单 -->
          <div class="drawer-section__table">
            <div class="stp-section-title">物料明细</div>
            <n-data-table
              :columns="vehicleColumns"
              :data="vehicles"
              :row-key="(row: ShippingTaskVehicle) => row.id ?? row.vin"
              size="small"
              :bordered="true"
              :scroll-x="1120"
            />
          </div>

          <!-- 发运信息：未回传节点显示「待回传」灰字 -->
          <DetailSection title="发运信息">
            <n-descriptions-item label="出库仓库">{{ task.factory || '-' }}</n-descriptions-item>
            <n-descriptions-item label="出库储位">{{ task.storage_location || '-' }}</n-descriptions-item>
            <n-descriptions-item label="发运方式">{{ task.ship_method || '-' }}</n-descriptions-item>
            <n-descriptions-item label="交付地区">{{ task.delivery_area || '-' }}</n-descriptions-item>
            <n-descriptions-item label="接车联系人">{{ task.receiver_name || '-' }}</n-descriptions-item>
            <n-descriptions-item label="接车联系人电话">
              {{ task.receiver_phone ? formatPhone(task.receiver_phone) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="交付地址" :span="3">
              {{ task.delivery_address || '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="计划提车日期">
              <span v-if="task.plan_pickup_date">{{ dateOnly(task.plan_pickup_date) }}</span>
              <span v-else class="muted">待回传</span>
            </n-descriptions-item>
            <n-descriptions-item label="发运时间">
              <span v-if="task.ship_time">{{ datetime(task.ship_time) }}</span>
              <span v-else class="muted">待回传</span>
            </n-descriptions-item>
            <n-descriptions-item label="出库时间">
              <span v-if="task.outbound_date">{{ datetime(task.outbound_date) }}</span>
              <span v-else class="muted">待回传</span>
            </n-descriptions-item>
            <n-descriptions-item label="到达时间">
              <span v-if="task.arrive_time">{{ datetime(task.arrive_time) }}</span>
              <span v-else class="muted">待回传</span>
            </n-descriptions-item>
            <n-descriptions-item label="里程">
              <span v-if="task.mileage !== null && task.mileage !== undefined && task.mileage !== ''">
                {{ task.mileage }} km
              </span>
              <span v-else class="muted">CRM 未下发</span>
            </n-descriptions-item>
            <n-descriptions-item label="计划运费">
              <MoneyText :value="task.plan_freight" prefix="¥" bold />
            </n-descriptions-item>
            <n-descriptions-item label="实际运费">
              <span v-if="task.actual_freight !== null && task.actual_freight !== undefined && task.actual_freight !== ''">
                <MoneyText :value="task.actual_freight" prefix="¥" bold />
              </span>
              <span v-else class="muted">司机到达后回填</span>
            </n-descriptions-item>
          </DetailSection>

          <!-- 承运信息 -->
          <DetailSection title="承运信息">
            <n-descriptions-item label="承运商">
              <span v-if="task.carrier_name">
                {{ task.carrier_name }}<template v-if="task.carrier_code">（{{ task.carrier_code }}）</template>
              </span>
              <span v-else class="muted">待派单</span>
            </n-descriptions-item>
            <n-descriptions-item label="司机">
              <span v-if="task.driver_name">{{ task.driver_name }}</span>
              <span v-else class="muted">承运商接单后分配</span>
            </n-descriptions-item>
            <n-descriptions-item label="司机电话">
              {{ task.driver_phone ? formatPhone(task.driver_phone) : '-' }}
            </n-descriptions-item>
            <n-descriptions-item label="承运单号">{{ task.transport_no || '-' }}</n-descriptions-item>
            <n-descriptions-item label="预计到达时间">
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

          <TransportLogAxis :logs="statusLogs" />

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

.drawer-section__table {
  min-width: 0;
  margin: -8px 0 20px;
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
