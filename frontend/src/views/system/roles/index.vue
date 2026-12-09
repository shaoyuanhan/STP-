<script setup lang="ts">
/**
 * 角色管理。功能权限按模块和按钮勾选，数据权限按承运商运单范围配置。
 */
import { computed, h, reactive, ref } from 'vue'
import type { DataTableColumns, FormInst, FormRules, TreeOption } from 'naive-ui'
import { NButton, NDropdown, NTooltip, useMessage } from 'naive-ui'
import PageTable from '@/components/PageTable.vue'
import QueryBar from '@/components/QueryBar.vue'
import QueryField from '@/components/QueryField.vue'
import StatusTag from '@/components/StatusTag.vue'
import ConfirmAction from '@/components/ConfirmAction.vue'
import DetailSection from '@/components/DetailSection.vue'
import {
  can,
  createRole, fetchMe, getProfile, getRole, listRoles, roleCatalog, saveRoleDataScope, saveRolePermissions, updateProfile, updateRole,
} from '@/services/portal'
import type { DataDimension, DataOperator, DataRuleMap, PermModule, RoleRow } from '@/services/portal'
import { datetime } from '@/utils/format'
import { useSessionStore } from '@/stores/session'

interface PageTableHandle {
  refresh: () => Promise<void>
}

const message = useMessage()
const session = useSessionStore()
const tableRef = ref<PageTableHandle | null>(null)
const filters = reactive({
  role_name: '',
  status: null as number | null,
})
const applied = ref({
  role_name: '',
  status: null as number | null,
  _t: 0,
})
const show = ref(false)
const saving = ref(false)
const formRef = ref<FormInst | null>(null)
const editingId = ref<number | null>(null)
const editingOriginalName = ref('')
const form = reactive({
  role_name: '',
  remark: '',
  status: 1,
})
const rules: FormRules = {
  role_name: [
    { required: true, message: '请填写角色名称', trigger: 'blur' },
    {
      validator: async (_rule, value: string) => {
        const roleName = String(value ?? '').trim()
        if (!roleName || (editingId.value && roleName === editingOriginalName.value)) return
        const result = await listRoles({ page: 1, size: 100, role_name: roleName })
        const duplicated = result.list.some((role) =>
          role.role_name.trim() === roleName && role.id !== editingId.value,
        )
        if (duplicated) throw new Error('角色名称已存在，请更换')
      },
      trigger: 'blur',
    },
  ],
}
const permOpen = ref(false)
const permRole = ref<RoleRow | null>(null)
const modules = ref<PermModule[]>([])
const carrierOptions = ref<Array<{ label: string; value: number }>>([])
const checked = ref<string[]>([])
const dimensions = ref<DataDimension[]>([])
const dataRules = ref<DataRuleMap>({})
const permSaving = ref(false)
const permLoading = ref(false)
const dataOpen = ref(false)
const dataRole = ref<RoleRow | null>(null)
const dataSaving = ref(false)
const dataLoading = ref(false)
const detailOpen = ref(false)
const detailLoading = ref(false)
const detailRole = ref<RoleRow | null>(null)
const detailModules = ref<PermModule[]>([])
const detailDimensions = ref<DataDimension[]>([])
const statusOpen = ref(false)
const statusTarget = ref<RoleRow | null>(null)
const statusSaving = ref(false)

const detailPermissions = computed(() => {
  const labels = new Map<string, string>(
    detailModules.value.flatMap((mod) =>
      mod.actions.map((action) => [action.code, `${mod.name} / ${action.name}`] as [string, string]),
    ),
  )
  return (detailRole.value?.permissions ?? []).map((code) => labels.get(code) || code)
})

const detailDataItems = computed(() => {
  const rules = detailRole.value?.data_rules ?? {}
  return detailDimensions.value.map((dim) => {
    const rule = rules[dim.key]
    if (dim.type === 'BOOLEAN') {
      const visible = rule?.operator === 'ALL'
      return {
        key: dim.key,
        label: dim.label,
        text: visible ? (dim.allDesc || dim.allLabel || '可见') : (dim.noneDesc || dim.noneLabel || '不可见'),
      }
    }
    if (!rule || rule.operator === 'NONE') {
      return { key: dim.key, label: dim.label, text: '未配置（无数据权限）' }
    }
    if (rule.operator === 'ALL') {
      return { key: dim.key, label: dim.label, text: dim.allLabel || '全部' }
    }
    if (rule.operator === 'SELF') {
      return { key: dim.key, label: dim.label, text: dim.selfLabel || '仅本人' }
    }
    const labelMap = new Map(dim.options.map((opt) => [String(opt.value), opt.label]))
    const names = (rule.values || []).map((val) => labelMap.get(String(val)) || String(val))
    return { key: dim.key, label: dim.label, text: names.length ? names.join('、') : '-' }
  })
})

/** 资源树分组（对齐侧栏菜单结构），承运商端 / 司机端单独成组 */
const MENU_GROUPS = [
  { key: 'g-dash', label: '工作台', mods: ['dashboard'] },
  { key: 'g-dispatch', label: '运输调度', mods: ['tasks', 'tracking', 'exceptions'] },
  { key: 'g-freight', label: '应付运费', mods: ['freight'] },
  { key: 'g-esign', label: '电子签章', mods: ['esigns'] },
  { key: 'g-base', label: '基础数据', mods: ['carriers', 'drivers', 'pickup-points'] },
  { key: 'g-system', label: '系统管理', mods: ['accounts', 'roles', 'outboundRecords'] },
  { key: 'g-carrier', label: '承运商后台', mods: ['portal-dashboard', 'portal-tasks', 'portal-drivers', 'portal-messages'] },
  { key: 'g-driver', label: '司机小程序', mods: ['mini-tasks'] },
] as const

/** 树数据：分组 → 模块 → 按钮（key 用模块 code / 按钮权限码） */
const treeData = computed<TreeOption[]>(() => MENU_GROUPS
  .map((group) => ({
    key: group.key,
    label: group.label,
    children: group.mods
      .map((code) => modules.value.find((mod) => mod.code === code))
      .filter((mod): mod is PermModule => Boolean(mod))
      .map((mod) => ({
        key: mod.code,
        label: mod.name,
        children: mod.actions.map((action) => ({ key: action.code, label: action.name })),
      })),
  }))
  .filter((group) => group.children.length))

const expandedKeys = ref<string[]>([])
const totalActions = computed(() => modules.value.reduce((sum, mod) => sum + mod.actions.length, 0))

/** 受控勾选集：叶子为按钮权限码，父级按「子级全选」推导补齐 */
const treeCheckedKeys = computed<string[]>(() => {
  const picked = new Set(checked.value)
  const keys = [...checked.value]
  for (const group of treeData.value) {
    const mods = group.children ?? []
    const full = mods.filter((mod) => (mod.children ?? []).every((leaf) => picked.has(String(leaf.key))))
    keys.push(...full.map((mod) => String(mod.key)))
    if (mods.length && full.length === mods.length) keys.push(String(group.key))
  }
  return keys
})

function onTreeChecked(keys: Array<string | number>) {
  const modCodes = new Set(modules.value.map((mod) => mod.code))
  const groupKeys = new Set<string>(MENU_GROUPS.map((group) => group.key))
  checked.value = keys
    .map(String)
    .filter((key) => !modCodes.has(key) && !groupKeys.has(key))
}

function checkAll(on: boolean) {
  checked.value = on ? modules.value.flatMap((mod) => mod.actions.map((action) => action.code)) : []
}

function search() {
  applied.value = {
    role_name: filters.role_name.trim(),
    status: filters.status,
    _t: Date.now(),
  }
}

function reset() {
  filters.role_name = ''
  filters.status = null
  search()
}

function openCreate() {
  editingId.value = null
  editingOriginalName.value = ''
  form.role_name = ''
  form.remark = ''
  form.status = 1
  show.value = true
}

function openEdit(row: RoleRow) {
  editingId.value = row.id
  editingOriginalName.value = row.role_name
  form.role_name = row.role_name
  form.remark = row.remark || ''
  form.status = Number(row.status) === 1 ? 1 : 0
  show.value = true
}

async function save() {
  try {
    await formRef.value?.validate()
  } catch {
    return
  }
  saving.value = true
  try {
    const payload = {
      role_name: form.role_name.trim(),
      remark: form.remark.trim(),
      status: form.status,
    }
    if (editingId.value) await updateRole(editingId.value, payload)
    else await createRole(payload)
    message.success(editingId.value ? '角色已更新' : '角色已创建，请继续配置权限')
    show.value = false
    await tableRef.value?.refresh()
  } catch (e) {
    message.error(e instanceof Error ? e.message : '保存失败')
  } finally {
    saving.value = false
  }
}

async function openDetail(row: RoleRow) {
  detailRole.value = row
  detailOpen.value = true
  detailLoading.value = true
  try {
    const [catalog, detail] = await Promise.all([roleCatalog(), getRole(row.id)])
    detailModules.value = catalog.modules
    detailDimensions.value = catalog.dimensions || []
    detailRole.value = detail
  } catch (e) {
    message.error(e instanceof Error ? e.message : '角色详情加载失败')
  } finally {
    detailLoading.value = false
  }
}

function openStatusConfirm(row: RoleRow) {
  statusTarget.value = row
  statusOpen.value = true
}

const statusConfirmTitle = computed(() =>
  Number(statusTarget.value?.status) === 1 ? '确认停用该角色？' : '确认启用该角色？',
)

const statusConfirmContent = computed(() => {
  const row = statusTarget.value
  if (!row) return ''
  return Number(row.status) === 1
    ? `停用后，绑定「${row.role_name}」的账号将无法正常使用该角色权限，确定停用吗？`
    : `启用后，绑定「${row.role_name}」的账号可恢复使用该角色权限，确定启用吗？`
})

async function confirmStatusChange() {
  const row = statusTarget.value
  if (!row) return
  const next = Number(row.status) === 1 ? 0 : 1
  statusSaving.value = true
  try {
    await updateRole(row.id, {
      role_name: row.role_name,
      remark: row.remark || '',
      status: next,
    })
    message.success(next === 1 ? '角色已启用' : '角色已停用')
    statusOpen.value = false
    await tableRef.value?.refresh()
  } catch (e) {
    message.error(e instanceof Error ? e.message : '状态更新失败')
  } finally {
    statusSaving.value = false
  }
}

function expandAll(expand: boolean) {
  if (!expand) {
    expandedKeys.value = []
    return
  }
  expandedKeys.value = treeData.value.flatMap((group) => [
    String(group.key),
    ...(group.children ?? []).map((mod) => String(mod.key)),
  ])
}

async function openPerm(row: RoleRow) {
  permRole.value = row
  permOpen.value = true
  permLoading.value = true
  try {
    const [catalog, detail] = await Promise.all([roleCatalog(), getRole(row.id)])
    modules.value = catalog.modules
    const allowedCodes = new Set(catalog.modules.flatMap((module) => module.actions.map((action) => action.code)))
    checked.value = (detail.permissions || []).filter((code) => allowedCodes.has(code))
    expandAll(true)
  } catch (e) {
    message.error(e instanceof Error ? e.message : '权限加载失败')
  } finally {
    permLoading.value = false
  }
}

async function savePerm() {
  if (!permRole.value) return
  permSaving.value = true
  try {
    await saveRolePermissions(permRole.value.id, { permissions: checked.value })
    if (getProfile()?.role_id === permRole.value.id) {
      const profile = await fetchMe()
      updateProfile(profile)
      session.applyProfile()
    }
    message.success('功能权限已保存，当前账号已立即生效，其他账号重新登录后生效')
    permOpen.value = false
  } catch (e) {
    message.error(e instanceof Error ? e.message : '保存失败')
  } finally {
    permSaving.value = false
  }
}

function setRuleOperator(key: string, operator: DataOperator) {
  const cur = dataRules.value[key] || { operator: 'ALL', values: [] }
  dataRules.value = {
    ...dataRules.value,
    [key]: { operator, values: operator === 'IN' ? cur.values : [] },
  }
}

function setRuleValues(key: string, values: Array<string | number>) {
  const cur = dataRules.value[key] || { operator: 'IN', values: [] }
  dataRules.value = {
    ...dataRules.value,
    [key]: { ...cur, values },
  }
}

async function openDataPerm(row: RoleRow) {
  dataRole.value = row
  dataOpen.value = true
  dataLoading.value = true
  try {
    const [catalog, detail] = await Promise.all([roleCatalog(), getRole(row.id)])
    dimensions.value = catalog.dimensions || []
    const nextRules: DataRuleMap = {}
    for (const dim of dimensions.value) {
      const existing = detail.data_rules?.[dim.key]
      nextRules[dim.key] = existing
        ? { operator: existing.operator, values: [...(existing.values || [])] }
        : { operator: 'NONE', values: [] }
    }
    dataRules.value = nextRules
  } catch (e) {
    message.error(e instanceof Error ? e.message : '数据权限加载失败')
  } finally {
    dataLoading.value = false
  }
}

async function saveDataPerm() {
  if (!dataRole.value) return
  for (const dim of dimensions.value) {
    const rule = dataRules.value[dim.key]
    if (rule?.operator === 'IN' && !rule.values.length) {
      message.warning(`请选择${dim.label}范围`)
      return
    }
  }
  dataSaving.value = true
  try {
    await saveRoleDataScope(dataRole.value.id, { data_rules: dataRules.value })
    if (getProfile()?.role_id === dataRole.value.id) {
      const profile = await fetchMe()
      updateProfile(profile)
      session.applyProfile()
    }
    message.success('数据权限已保存，当前账号已立即生效，其他账号重新登录后生效')
    dataOpen.value = false
  } catch (e) {
    message.error(e instanceof Error ? e.message : '保存失败')
  } finally {
    dataSaving.value = false
  }
}

function handleMoreAction(key: string | number, row: RoleRow) {
  if (key === 'permissions') openPerm(row)
  if (key === 'data') openDataPerm(row)
  if (key === 'status') openStatusConfirm(row)
}

const columns: DataTableColumns<RoleRow> = [
  { title: '角色名称', key: 'role_name', width: 160, ellipsis: { tooltip: true } },
  { title: '说明', key: 'remark', width: 260, ellipsis: { tooltip: true }, render: (row) => row.remark || '-' },
  {
    title: '状态',
    key: 'status',
    width: 100,
    render: (row) => h(StatusTag, { type: 'enable', value: row.status }),
  },
  { title: '创建人', key: 'create_name', width: 120, render: (row) => row.create_name || '-' },
  { title: '创建时间', key: 'create_time', width: 180, render: (row) => (row.create_time ? datetime(row.create_time) : '-') },
  { title: '更新人', key: 'update_name', width: 120, render: (row) => row.update_name || '-' },
  { title: '更新时间', key: 'update_time', width: 180, render: (row) => (row.update_time ? datetime(row.update_time) : '-') },
  {
    title: '操作',
    key: 'actions',
    width: 180,
    align: 'center',
    fixed: 'right',
    render: (row) => {
      const moreOptions = [
        ...(can('roles:perm') ? [{ label: '功能权限', key: 'permissions' }, { label: '数据权限', key: 'data' }] : []),
        ...(can('roles:edit') && !(Number(row.builtin) === 1 && row.role_kind === 'SUPER')
          ? [{ label: Number(row.status) === 1 ? '停用' : '启用', key: 'status' }]
          : []),
      ]
      return h('div', { class: 'action-buttons' }, [
        h(NButton, { size: 'small', quaternary: true, type: 'primary', onClick: () => openDetail(row) }, { default: () => '详情' }),
        can('roles:edit')
          ? h(NButton, { size: 'small', quaternary: true, type: 'primary', onClick: () => openEdit(row) }, { default: () => '编辑' })
          : null,
        moreOptions.length
          ? h(
              NDropdown,
              {
                trigger: 'click',
                placement: 'bottom-end',
                options: moreOptions,
                onSelect: (key: string | number) => handleMoreAction(key, row),
              },
              { default: () => h(NButton, { size: 'small', quaternary: true, type: 'primary' }, { default: () => '更多' }) },
            )
          : null,
      ])
    },
  },
]

function remote({ page, pageSize }: { page: number; pageSize: number }) {
  return listRoles({
    page,
    size: pageSize,
    role_name: applied.value.role_name || undefined,
    status: applied.value.status,
  })
}
</script>

<template>
  <div class="stp-page">
    <!-- 筛选栏 -->
    <n-card class="query-card" :bordered="false">
      <QueryBar>
        <QueryField label="角色名称">
          <n-input v-model:value="filters.role_name" clearable placeholder="请输入角色名称" @keydown.enter="search" />
        </QueryField>
        <QueryField label="状态">
          <n-select
            v-model:value="filters.status"
            placeholder="请选择状态"
            clearable
            :options="[{ label: '启用', value: 1 }, { label: '停用', value: 0 }]"
          />
        </QueryField>
        <template #actions>
          <n-button @click="reset">重置</n-button>
          <n-button type="primary" @click="search">查询</n-button>
        </template>
      </QueryBar>
    </n-card>

    <!-- 列表 -->
    <n-card class="table-card" :bordered="false">
      <div class="table-toolbar">
        <span class="table-toolbar__hint">
          功能权限控制模块和按钮 · 数据权限控制可见的承运商运单范围
        </span>
        <n-button v-if="can('roles:create')" type="primary" @click="openCreate">新增角色</n-button>
      </div>
      <PageTable ref="tableRef" :columns="columns" :remote="remote" :query="applied" :scroll-x="1380" />
    </n-card>

    <n-drawer v-model:show="detailOpen" :width="'min(760px, 94vw)'" placement="right">
      <n-drawer-content title="角色详情" closable :native-scrollbar="false">
        <n-spin :show="detailLoading">
          <template v-if="detailRole">
            <DetailSection title="角色信息" :column="2">
              <n-descriptions-item label="角色名称">{{ detailRole.role_name }}</n-descriptions-item>
              <n-descriptions-item label="状态">
                <StatusTag type="enable" :value="detailRole.status" />
              </n-descriptions-item>
              <n-descriptions-item label="说明" :span="2">{{ detailRole.remark || '-' }}</n-descriptions-item>
              <n-descriptions-item label="创建人">{{ detailRole.create_name || '-' }}</n-descriptions-item>
              <n-descriptions-item label="创建时间">
                {{ detailRole.create_time ? datetime(detailRole.create_time) : '-' }}
              </n-descriptions-item>
              <n-descriptions-item label="更新人">{{ detailRole.update_name || '-' }}</n-descriptions-item>
              <n-descriptions-item label="更新时间">
                {{ detailRole.update_time ? datetime(detailRole.update_time) : '-' }}
              </n-descriptions-item>
            </DetailSection>
            <DetailSection title="功能权限" :column="1">
              <n-descriptions-item label="已配置权限">
                <n-space v-if="detailPermissions.length" :size="6">
                  <n-tag v-for="item in detailPermissions" :key="item" size="small" :bordered="false">
                    {{ item }}
                  </n-tag>
                </n-space>
                <span v-else>-</span>
              </n-descriptions-item>
            </DetailSection>
            <DetailSection title="数据权限" :column="1">
              <n-descriptions-item v-for="item in detailDataItems" :key="item.key" :label="item.label">
                {{ item.text }}
              </n-descriptions-item>
            </DetailSection>
          </template>
        </n-spin>
      </n-drawer-content>
    </n-drawer>

    <n-modal v-model:show="show" preset="card" :title="editingId ? '编辑角色' : '新增角色'" style="width: 600px">
      <n-form ref="formRef" :model="form" :rules="rules" label-placement="left" label-width="100" require-mark-placement="left">
        <n-form-item label="角色名称" path="role_name">
          <n-input v-model:value="form.role_name" />
        </n-form-item>
        <n-form-item label="说明">
          <n-input v-model:value="form.remark" type="textarea" :autosize="{ minRows: 2, maxRows: 4 }" />
        </n-form-item>
      </n-form>
      <template #footer>
        <n-space justify="end">
          <n-button type="primary" :loading="saving" @click="save">保存</n-button>
          <n-button @click="show = false">取消</n-button>
        </n-space>
      </template>
    </n-modal>

    <n-modal
      v-model:show="permOpen"
      preset="card"
      style="width: min(780px, 94vw)"
      :mask-closable="!permSaving"
    >
      <template #header>
        <div class="perm-head">
          <span class="perm-head__title">功能权限配置</span>
          <n-tag v-if="permRole" size="small" type="info" :bordered="false">{{ permRole.role_name }}</n-tag>
        </div>
      </template>

      <n-spin :show="permLoading">
        <div class="perm-panel">
          <div class="perm-panel__bar">
            <span class="perm-panel__summary">
              已选 <b>{{ checked.length }}</b> / {{ totalActions }} 项操作权限
            </span>
            <n-space :size="4" align="center">
              <n-button text size="small" @click="expandAll(true)">展开全部</n-button>
              <n-divider vertical />
              <n-button text size="small" @click="expandAll(false)">收起</n-button>
              <n-divider vertical />
              <n-button text type="primary" size="small" @click="checkAll(true)">全选</n-button>
              <n-divider vertical />
              <n-button text size="small" @click="checkAll(false)">清空</n-button>
            </n-space>
          </div>
          <n-tree
            v-model:expanded-keys="expandedKeys"
            :checked-keys="treeCheckedKeys"
            :data="treeData"
            checkable
            cascade
            :selectable="false"
            block-line
            expand-on-click
            :indent="22"
            class="perm-panel__tree"
            @update:checked-keys="onTreeChecked"
          />
        </div>
      </n-spin>

      <template #footer>
        <div class="perm-footer">
          <span class="perm-footer__count">
            已选 <b>{{ checked.length }}</b> 项功能权限
          </span>
          <n-space :size="8">
            <n-button @click="permOpen = false">取消</n-button>
            <n-button type="primary" :loading="permSaving" @click="savePerm">保存功能权限</n-button>
          </n-space>
        </div>
      </template>
    </n-modal>

    <n-modal
      v-model:show="dataOpen"
      preset="card"
      style="width: min(760px, 94vw)"
      :mask-closable="!dataSaving"
    >
      <template #header>
        <div class="perm-head">
          <span class="perm-head__title">数据权限配置</span>
          <n-tag v-if="dataRole" size="small" type="info" :bordered="false">{{ dataRole.role_name }}</n-tag>
        </div>
      </template>

      <n-spin :show="dataLoading">
        <div class="data-matrix">
          <div class="data-matrix__head">
            <span>权限维度</span>
            <span>范围模式</span>
            <span>限定范围值</span>
          </div>
          <div class="data-matrix__body">
            <div v-for="dim in dimensions" :key="dim.key" class="data-matrix__row">
              <div class="data-matrix__dim">
                <span class="data-matrix__label">{{ dim.label }}</span>
                <n-tooltip trigger="hover" placement="top">
                  <template #trigger>
                    <span class="data-matrix__help">?</span>
                  </template>
                  {{ dim.desc }}
                </n-tooltip>
              </div>
              <div class="data-matrix__op">
                <n-radio-group
                  size="small"
                  :value="dataRules[dim.key]?.operator || 'NONE'"
                  @update:value="(op) => setRuleOperator(dim.key, op)"
                >
                  <n-radio-button value="ALL">{{ dim.allLabel }}</n-radio-button>
                  <n-radio-button v-if="dim.operators.includes('NONE')" value="NONE">{{ dim.noneLabel || '不可见' }}</n-radio-button>
                  <n-radio-button v-if="dim.operators.includes('IN')" value="IN">指定</n-radio-button>
                  <n-radio-button v-if="dim.operators.includes('SELF')" value="SELF">仅本人</n-radio-button>
                </n-radio-group>
              </div>
              <div class="data-matrix__val">
                <span v-if="dim.type === 'BOOLEAN'" class="data-matrix__all">
                  {{ dataRules[dim.key]?.operator === 'ALL' ? (dim.allDesc || dim.allLabel) : (dim.noneDesc || dim.noneLabel || '不可见') }}
                </span>
                <n-select
                  v-else-if="dataRules[dim.key]?.operator === 'IN'"
                  size="small"
                  :value="dataRules[dim.key]?.values || []"
                  multiple
                  filterable
                  max-tag-count="responsive"
                  :options="dim.options"
                  :placeholder="`请选择${dim.label}`"
                  @update:value="(vals) => setRuleValues(dim.key, vals)"
                />
                <span v-else-if="dataRules[dim.key]?.operator === 'SELF'" class="data-matrix__self">
                  仅限当前登录人本人数据
                </span>
                <span v-else-if="dataRules[dim.key]?.operator === 'NONE'" class="data-matrix__self">
                  未配置（无数据权限，请在左侧选择）
                </span>
                <span v-else class="data-matrix__all">不限制（全部可见）</span>
              </div>
            </div>
          </div>
        </div>
      </n-spin>

      <template #footer>
        <div class="perm-footer">
          <span class="perm-footer__count">仅更新数据权限，不影响功能权限；保存后当前账号立即生效</span>
          <n-space :size="8">
            <n-button @click="dataOpen = false">取消</n-button>
            <n-button type="primary" :loading="dataSaving" @click="saveDataPerm">保存数据权限</n-button>
          </n-space>
        </div>
      </template>
    </n-modal>

    <ConfirmAction
      v-model:show="statusOpen"
      :type="Number(statusTarget?.status) === 1 ? 'error' : 'default'"
      :title="statusConfirmTitle"
      :content="statusConfirmContent"
      :confirm-text="Number(statusTarget?.status) === 1 ? '确认停用' : '确认启用'"
      :loading="statusSaving"
      :auto-close="false"
      @confirm="confirmStatusChange"
    />
  </div>
</template>

<style scoped>
/* 表格 render 函数内的元素不带本组件 scoped 属性，用 :deep() 保证命中 */
:deep(.roles-status) {
  white-space: nowrap;
}
:deep(.roles-status--on) {
  color: #18a058;
}
:deep(.roles-status--off) {
  color: #999999;
}
/* ---- 配置权限弹窗 ---- */
.perm-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.perm-head__title {
  color: #2d3033;
  font-size: 15px;
  font-weight: 600;
}
.perm-head__role {
  color: #666666;
  font-size: 13px;
}
.perm-panel {
  border: 1px solid #e8ecf2;
  border-radius: 8px;
  overflow: hidden;
  background: #ffffff;
}
.perm-panel__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 46px;
  padding: 0 16px;
  background: #f7f9fc;
  border-bottom: 1px solid #e8ecf2;
}
.perm-panel__summary {
  color: #596069;
  font-size: 13px;
}
.perm-panel__summary b {
  color: #1890ff;
  font-weight: 600;
}
.perm-panel__tree {
  height: 52vh;
  padding: 8px 10px;
  overflow: auto;
  box-sizing: border-box;
}
.data-matrix {
  border: 1px solid #e8ecf2;
  border-radius: 8px;
  overflow: hidden;
  background: #ffffff;
}
.data-matrix__head {
  display: grid;
  grid-template-columns: 120px 180px 1fr;
  gap: 12px;
  padding: 10px 14px;
  background: #f7f9fc;
  border-bottom: 1px solid #e8ecf2;
  color: #596069;
  font-size: 12px;
  font-weight: 600;
}
.data-matrix__body {
  max-height: 54vh;
  overflow-y: auto;
}
.data-matrix__row {
  display: grid;
  grid-template-columns: 120px 180px 1fr;
  gap: 12px;
  align-items: center;
  padding: 10px 14px;
  border-bottom: 1px solid #f0f2f5;
  transition: background-color 0.15s ease;
}
.data-matrix__row:last-child {
  border-bottom: 0;
}
.data-matrix__row:hover {
  background: #fafbfd;
}
.data-matrix__dim {
  display: flex;
  align-items: center;
  gap: 6px;
}
.data-matrix__label {
  color: #1f2329;
  font-size: 13px;
  font-weight: 500;
}
.data-matrix__help {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: #eef1f6;
  color: #86909c;
  font-size: 11px;
  cursor: help;
}
.data-matrix__op {
  display: flex;
  align-items: center;
}
.data-matrix__val {
  min-width: 0;
}
.data-matrix__all {
  color: #86909c;
  font-size: 12px;
}
.data-matrix__self {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 4px;
  background: #f0f7ff;
  color: #0958d9;
  font-size: 12px;
}
@media (max-width: 640px) {
  .data-matrix__head {
    display: none;
  }
  .data-matrix__row {
    grid-template-columns: 1fr;
    gap: 8px;
  }
}
.perm-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.perm-footer__count {
  color: #999999;
  font-size: 12px;
}
.perm-footer__count b {
  color: #1890ff;
  font-weight: 600;
}
</style>
