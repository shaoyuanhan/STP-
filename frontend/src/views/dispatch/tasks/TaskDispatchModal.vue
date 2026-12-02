<script setup lang="ts">
/**
 * 派单 / 改派弹窗（契约 5.4 + 既有需求 2）
 *
 * - 承运商下拉：仅合作中可选，已停用置灰并标注「不可派单」；改派时排除原承运商
 * - 线路参考价只读（= CRM 同步计划运费，不可修改）
 * - 派单备注 ≤500 字（存 dispatch_record.remark）
 * - 提交携带列表行 version（乐观锁）；D0001 冲突提示并通知父级刷新列表
 * - 打开时拉取任务详情：取权威参考价/原承运商；
 *   是否允许本操作以后端返回的 allowedActions 为准（前端不做状态判断）
 * - 成功提示直接使用后端信封 message（含狮桥同步说明文案）
 */
import { computed, reactive, ref, watch } from 'vue'
import type { FormInst, FormRules, SelectOption } from 'naive-ui'
import { useMessage } from 'naive-ui'
import MoneyText from '@/components/MoneyText.vue'
import { calculateCarrierFreight, listAllCarriers } from '@/services/carriers'
import { dispatchTask, getShippingTask, reassignDispatch } from '@/services/tasks'
import type {
  Carrier,
  CarrierFreightCalcResult,
  ShippingTask,
  ShippingTaskDetail,
  ShippingTaskListItem,
} from '@/types/api'
import { buildCarrierOptions, describeApiError, type TaskRowExt } from './shared'

const props = defineProps<{
  show: boolean
  /** dispatch=派单（仅待派单）；reassign=改派（仅已派单，换承运商） */
  mode: 'dispatch' | 'reassign'
  task: ShippingTaskListItem | null
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'success'): void
  (e: 'conflict'): void
}>()

const message = useMessage()

const isReassign = computed(() => props.mode === 'reassign')

// ---------------- 承运商下拉 ----------------
const carriers = ref<Carrier[]>([])
const carrierOptions = ref<SelectOption[]>([])
const carriersLoading = ref(false)

async function loadCarriers() {
  carriersLoading.value = true
  try {
    carriers.value = await listAllCarriers()
  } catch {
    carriers.value = []
  } finally {
    carriersLoading.value = false
  }
  rebuildCarrierOptions()
}

function rebuildCarrierOptions() {
  carrierOptions.value = buildCarrierOptions(carriers.value, originalCarrierId.value)
}

// ---------------- 打开时拉取任务详情（权威参考价/原承运商/后端可用操作） ----------------
const detailTask = ref<ShippingTask | null>(null)
const allowedActions = ref<string[] | null>(null)
const detailLoading = ref(false)
let detailReqId = 0

async function loadDetail() {
  const row = props.task
  if (!row) return
  const reqId = ++detailReqId
  detailLoading.value = true
  try {
    const detail: ShippingTaskDetail = await getShippingTask(row.id)
    if (reqId !== detailReqId) return
    detailTask.value = detail.task
    allowedActions.value = detail.allowedActions ?? []
  } catch {
    if (reqId === detailReqId) {
      detailTask.value = null
      allowedActions.value = null
    }
  } finally {
    if (reqId === detailReqId) detailLoading.value = false
  }
  rebuildCarrierOptions()
}

// ---------------- 表单 ----------------
const formRef = ref<FormInst | null>(null)
const form = reactive({
  carrier_id: null as number | null,
  remark: '',
})
const submitting = ref(false)

const rules: FormRules = {
  carrier_id: {
    required: true,
    type: 'number',
    message: '请选择承运商',
    trigger: ['blur', 'change'],
  },
}

/** 上游运费：详情优先，列表行兜底 */
const upstreamFreight = computed(
  () => detailTask.value?.crm_plan_freight ?? props.task?.crm_plan_freight ?? null,
)
const endpointsChanged = computed(
  () => Number(detailTask.value?.endpoints_changed ?? props.task?.endpoints_changed) === 1,
)
const shouldCalcCarrierFreight = computed(
  () => upstreamFreight.value == null || endpointsChanged.value,
)
const selectedCarrier = computed(
  () => carriers.value.find((c) => c.id === form.carrier_id) ?? null,
)
const taskMileage = computed<number | null>(() => {
  const detail = detailTask.value
  const row = props.task
  const candidates = [detail?.route_mileage, row?.route_mileage, detail?.mileage, row?.mileage]
  for (const raw of candidates) {
    const n = Number(raw)
    if (Number.isFinite(n) && n > 0) return n
  }
  return null
})

const freightCalc = ref<CarrierFreightCalcResult | null>(null)
const freightCalcLoading = ref(false)
let calcReqId = 0

async function refreshFreightCalc() {
  const carrierId = form.carrier_id
  const mileage = taskMileage.value
  if (!carrierId || !mileage || !shouldCalcCarrierFreight.value) {
    freightCalc.value = null
    return
  }
  const reqId = ++calcReqId
  freightCalcLoading.value = true
  try {
    const res = await calculateCarrierFreight(carrierId, { mileage })
    if (reqId === calcReqId) freightCalc.value = res
  } catch {
    if (reqId === calcReqId) freightCalc.value = null
  } finally {
    if (reqId === calcReqId) freightCalcLoading.value = false
  }
}

watch([() => form.carrier_id, taskMileage, shouldCalcCarrierFreight], () => {
  refreshFreightCalc()
})

/** 改派时排除的原承运商 ID：详情 carrier_id 优先，名称唯一兜底 */
const originalCarrierId = computed<number | null>(() => {
  if (!isReassign.value) return null
  if (detailTask.value?.carrier_id != null) return detailTask.value.carrier_id
  const name = props.task?.carrier_name
  const hit = name ? carriers.value.find((c) => c.carrier_name === name) : null
  return hit?.id ?? null
})

// 详情返回后需按原承运商重建下拉
watch(originalCarrierId, () => rebuildCarrierOptions())

/**
 * 当前状态是否允许本操作：以后端详情返回的 allowedActions 为准
 * （WAIT_DISPATCH→[DISPATCH,BATCH_DISPATCH]，DISPATCHED→[CANCEL_DISPATCH,REASSIGN]）；
 * 详情未加载成功时不拦截，由提交接口做最终校验。
 */
const actionBlocked = computed(() => {
  const actions = allowedActions.value
  if (!actions) return false
  const expected = isReassign.value ? 'REASSIGN' : 'DISPATCH'
  return !actions.includes(expected)
})

watch(
  () => props.show,
  (visible) => {
    if (!visible) return
    form.carrier_id = null
    form.remark = ''
    formRef.value?.restoreValidation()
    detailTask.value = null
    allowedActions.value = null
    freightCalc.value = null
    carriers.value = []
    carrierOptions.value = []
    loadCarriers()
    loadDetail()
  },
)

function close() {
  emit('update:show', false)
}

async function handleSubmit() {
  const row = props.task
  if (!row || submitting.value) return
  try {
    await formRef.value?.validate()
  } catch {
    return
  }
  if (actionBlocked.value) return
  submitting.value = true
  try {
    const payload = {
      task_id: row.id,
      carrier_id: form.carrier_id as number,
      remark: form.remark.trim() || undefined,
      version: row.version, // 乐观锁：携带列表行 version
    }
    // 成功提示直接使用后端信封 message（含狮桥同步说明文案），前端不拼接
    if (isReassign.value) {
      const env = await reassignDispatch(payload)
      message.success(env.message)
    } else {
      const env = await dispatchTask(payload)
      message.success(env.message)
    }
    close()
    emit('success')
  } catch (error) {
    const described = describeApiError(error)
    if (described.code === 'D0001') {
      message.error(described.message)
      close()
      emit('conflict')
    } else {
      message.error(described.message)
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
    :title="`${isReassign ? '改派' : '派单'} · ${task?.task_no ?? ''}`"
    class="form-modal dispatch-modal"
    :style="{ width: '600px', maxWidth: '94vw' }"
    :mask-closable="!submitting"
    @update:show="(value: boolean) => emit('update:show', value)"
  >
    <div v-if="task" class="dispatch-modal__body">
      <n-alert v-if="actionBlocked" type="error" class="dispatch-modal__alert">
        任务状态已变化，当前不可{{ isReassign ? '改派' : '派单' }}，请关闭后刷新列表
      </n-alert>

      <n-form
        ref="formRef"
        :model="form"
        :rules="rules"
        label-placement="left"
        label-width="100"
        require-mark-placement="left"
      >
        <n-form-item v-if="isReassign" label="当前承运商">
          <span>{{ task.carrier_name || '-' }}</span>
        </n-form-item>
        <n-form-item label="上游运费">
          <div class="dispatch-modal__price">
            <MoneyText v-if="upstreamFreight != null" :value="upstreamFreight" prefix="¥" bold />
            <span v-else class="dispatch-modal__empty">-</span>
            <span v-if="taskMileage" class="dispatch-modal__price-note">里程 {{ taskMileage }} km</span>
          </div>
        </n-form-item>
        <n-form-item label="承运商" path="carrier_id">
          <n-select
            v-model:value="form.carrier_id"
            class="dispatch-modal__select"
            :options="carrierOptions"
            :loading="carriersLoading"
            filterable
            :placeholder="isReassign ? '请选择新的承运商' : '请选择承运商'"
          />
        </n-form-item>
        <n-form-item v-if="form.carrier_id" label="运输线路">
          <span class="dispatch-modal__text">{{ selectedCarrier?.cooperation_routes || '-' }}</span>
        </n-form-item>
        <template v-if="form.carrier_id && taskMileage">
          <n-form-item v-if="!shouldCalcCarrierFreight" label="计费说明">
            <span class="dispatch-modal__price-note">
              已按上游运费执行，{{ isReassign ? '改派' : '派单' }}后不重新计算
            </span>
          </n-form-item>
          <n-form-item v-else-if="freightCalcLoading" label="计算运费">
            <span class="dispatch-modal__price-note">正在按承运商标准计算...</span>
          </n-form-item>
          <template v-else-if="freightCalc && freightCalc.configured">
            <n-form-item label="计算运费">
              <MoneyText :value="freightCalc.plan_freight" prefix="¥" bold class="dispatch-modal__price-amount" />
            </n-form-item>
            <n-form-item label="运费计算标准">
              <n-tag size="small" type="info" :bordered="false">区间 {{ freightCalc.rule_label }}</n-tag>
            </n-form-item>
            <n-form-item label="计算公式">
              <span class="dispatch-modal__price-note">
                {{ freightCalc.mileage }} km × {{ freightCalc.unit_price }} 元/km，{{ isReassign ? '改派' : '派单' }}后将更新计划运费
              </span>
            </n-form-item>
          </template>
          <n-form-item v-else label="计算运费">
            <span class="dispatch-modal__price-note">
              该承运商未配置计费标准，{{ isReassign ? '改派' : '派单' }}后保留原计划运费
            </span>
          </n-form-item>
        </template>
        <n-form-item label="派单备注">
          <n-input
            v-model:value="form.remark"
            type="textarea"
            :rows="3"
            maxlength="500"
            show-count
            :placeholder="
              isReassign ? '选填，改派说明（如：原承运商运力不足）' : '选填，调度派单说明（如：加急发运、限高架车辆注意）'
            "
          />
        </n-form-item>
      </n-form>
    </div>

    <template #footer>
      <div class="modal-footer">
        <n-button
          type="primary"
          :loading="submitting"
          :disabled="actionBlocked"
          @click="handleSubmit"
        >
          {{ isReassign ? '确认改派' : '确认派单' }}
        </n-button>
        <n-button :disabled="submitting" @click="close">取消</n-button>
      </div>
    </template>
  </n-modal>
</template>

<style scoped>
.dispatch-modal__body {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dispatch-modal__alert {
  margin-bottom: 12px;
}

.dispatch-modal__select {
  width: 100%;
}

.dispatch-modal__price {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
}

.dispatch-modal__price-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: 8px 12px;
  border-radius: 6px;
  background: #f7f9fc;
  border: 1px solid #e6ecf5;
}

.dispatch-modal__price-main {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dispatch-modal__price-amount {
  font-size: 16px;
  color: #1677ff;
}

.dispatch-modal__price-note {
  font-size: 12px;
  line-height: 1.5;
  color: #8a9099;
}
</style>
