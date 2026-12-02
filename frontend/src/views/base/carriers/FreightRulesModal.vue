<script setup lang="ts">
/**
 * 承运商里程阶梯计费标准配置弹窗
 * 计价口径：全额阶梯（计划运费 = 里程 × 对应里程区间单价）
 */
import { ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import {
  getCarrierFreightRules,
  getDefaultFreightRules,
  saveCarrierFreightRules,
  saveDefaultFreightRules,
} from '@/services/carriers'
import type { Carrier, CarrierFreightRule } from '@/types/api'

const props = defineProps<{
  show: boolean
  carrier: Carrier | null
  isDefault?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'saved'): void
}>()

const message = useMessage()

const loading = ref(false)
const saving = ref(false)
const rules = ref<CarrierFreightRule[]>([])

async function loadRules() {
  if (!props.isDefault && !props.carrier) return
  loading.value = true
  try {
    const list = props.isDefault
      ? await getDefaultFreightRules()
      : (await getCarrierFreightRules(props.carrier!.id)).rules ?? []
    rules.value = list.map((r) => ({
      min_mileage: Number(r.min_mileage),
      max_mileage: r.max_mileage == null ? null : Number(r.max_mileage),
      unit_price: Number(r.unit_price),
    }))
  } catch (err) {
    message.error(err instanceof Error ? err.message : '加载计费标准失败')
    rules.value = []
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.show, props.carrier?.id, props.isDefault] as const,
  ([visible]) => {
    if (visible && (props.isDefault || props.carrier)) {
      loadRules()
    }
  },
)

async function applyDefaultTemplate() {
  try {
    const tpl = await getDefaultFreightRules()
    rules.value = tpl.map((r) => ({
      min_mileage: Number(r.min_mileage),
      max_mileage: r.max_mileage == null ? null : Number(r.max_mileage),
      unit_price: Number(r.unit_price),
    }))
    message.success('已填入默认阶梯计费模板，请确认后保存')
  } catch (err) {
    message.error(err instanceof Error ? err.message : '获取默认模板失败')
  }
}

function addRow() {
  const last = rules.value[rules.value.length - 1]
  const nextMin = last?.max_mileage != null ? Number(last.max_mileage) : 0
  rules.value.push({
    min_mileage: nextMin,
    max_mileage: null,
    unit_price: 3.0,
  })
}

function removeRow(index: number) {
  rules.value.splice(index, 1)
}

async function handleSave() {
  if ((!props.isDefault && !props.carrier) || saving.value) return
  saving.value = true
  try {
    const env = props.isDefault
      ? await saveDefaultFreightRules(rules.value)
      : await saveCarrierFreightRules(props.carrier!.id, rules.value)
    message.success(env.message || '计费标准保存成功')
    emit('saved')
    emit('update:show', false)
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <n-modal
    :show="show"
    preset="card"
    size="huge"
    :bordered="false"
    :title="isDefault ? '默认阶梯计费标准配置' : (carrier ? `计费标准配置 · ${carrier.carrier_name}` : '计费标准配置')"
    :style="{ width: '720px', maxWidth: '95vw' }"
    :mask-closable="!saving"
    :closable="!saving"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <n-spin :show="loading">
      <div class="freight-rules__toolbar">
        <n-space>
          <n-button v-if="!isDefault" size="small" secondary type="primary" @click="applyDefaultTemplate">
            套用默认阶梯模板
          </n-button>
          <n-button size="small" secondary @click="addRow">新增区间</n-button>
        </n-space>
      </div>

      <n-table :bordered="true" :single-line="false" size="small" class="freight-rules__table">
        <thead>
          <tr>
            <th style="width: 56px; text-align: center">序号</th>
            <th>起始里程 (km)</th>
            <th>截止里程 (km, 留空=以上)</th>
            <th>上游单价 (元/km)</th>
            <th style="width: 72px; text-align: center">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!rules.length">
            <td colspan="5" style="text-align: center; color: #8c8c8c; padding: 20px">
              暂未配置计费标准，可点击上方「套用默认阶梯模板」或「新增区间」
            </td>
          </tr>
          <tr v-for="(row, index) in rules" :key="index">
            <td style="text-align: center">{{ index + 1 }}</td>
            <td>
              <n-input-number
                v-model:value="row.min_mileage"
                :min="0"
                :precision="2"
                size="small"
                style="width: 100%"
              />
            </td>
            <td>
              <n-input-number
                v-model:value="row.max_mileage"
                :min="0"
                :precision="2"
                size="small"
                clearable
                placeholder="留空表示以上"
                style="width: 100%"
              />
            </td>
            <td>
              <n-input-number
                v-model:value="row.unit_price"
                :min="0.01"
                :step="0.1"
                :precision="2"
                size="small"
                style="width: 100%"
              />
            </td>
            <td style="text-align: center">
              <n-button size="tiny" quaternary type="error" @click="removeRow(index)">删除</n-button>
            </td>
          </tr>
        </tbody>
      </n-table>

    </n-spin>

    <template #footer>
      <div class="modal-footer">
        <n-button :disabled="saving" @click="emit('update:show', false)">取消</n-button>
        <n-button type="primary" :loading="saving" @click="handleSave">保存计费标准</n-button>
      </div>
    </template>
  </n-modal>
</template>

<style scoped>
.freight-rules__toolbar {
  margin-bottom: 10px;
}
.freight-rules__table {
  margin-bottom: 14px;
}
.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
