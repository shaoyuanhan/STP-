/**
 * 电子签台账接口（契约 5.7，/api/esign-records，snake_case）
 */

import { download, get } from './http'
import type { EsignQuery, EsignRecord, PageResult, TaskStatus } from '@/types/api'

/** 台账联查行：后端列表额外联查 shipping_task 的任务状态与客户名称 */
export interface EsignRow extends EsignRecord {
  /** 关联任务当前状态（任务可能已删除，此时为空） */
  task_status?: TaskStatus | null
  /** 客户名称（联查 shipping_task.customer_name） */
  customer_name?: string | null
  /** CRM 下发的委托方名称 */
  party_consignor?: string | null
  /** CRM 下发的承运商名称 */
  party_carrier?: string | null
  /** CRM 下发的客户名称，物流交接单为空 */
  party_customer?: string | null
  /** 物流步骤完成时间 */
  logistics_sign_time?: string | null
  /** 客户步骤完成时间，物流交接单为空 */
  customer_sign_time?: string | null
  /** 订单号（联查 shipping_task.order_no） */
  order_no?: string | null
  /** 该 VIN 当前未废弃物流单状态 */
  logistics_sign_status?: string | null
  /** 该 VIN 当前未废弃客户单状态 */
  customer_sign_status?: string | null
}

export interface EsignFlow {
  id: number
  vin: string
  esign_id: string
  sign_status: string
  event_time: string
  party_customer?: string | null
  sign_party?: string | null
  sign_type?: string | null
  record_status?: string | null
}

export type EsignKindHint = {
  esign_id?: string | null
  sign_status?: string | null
  party_customer?: string | null
  sign_party?: string | null
  sign_type?: string | null
  party_consignor?: string | null
  party_carrier?: string | null
  initiate_time?: string | null
  logistics_sign_time?: string | null
  customer_sign_time?: string | null
}

const LOGISTICS_FLOW_STATUSES = new Set(['深向-物流:待物流签署', '深向-物流:已完成签署', '已过期/已废弃'])
const CUSTOMER_FLOW_STATUSES = new Set([
  '深向-物流-客户:待物流签署',
  '深向-物流-客户:待客户签署',
  '已完成签署',
  '已过期/已废弃',
])

/** 客户交接单：状态以深向-物流-客户开头，或记录上有客户名 / 签署方含客户 / 类型为客户电子签。 */
export function isCustomerEsignKind(row: EsignKindHint) {
  return (
    String(row.sign_status || '').startsWith('深向-物流-客户')
    || Boolean(row.party_customer)
    || String(row.sign_party || '').includes('客户')
    || String(row.sign_type || '').includes('客户')
  )
}

function kindOfEsignId(esignId: string, records: EsignKindHint[], flows: EsignFlow[]): 'customer' | 'logistics' {
  const record = records.find((row) => row.esign_id === esignId)
  if (record) return isCustomerEsignKind(record) ? 'customer' : 'logistics'
  const sample = flows.find((row) => row.esign_id === esignId)
  if (sample && (sample.record_status || sample.party_customer || sample.sign_party || sample.sign_type)) {
    return isCustomerEsignKind({
      esign_id: esignId,
      sign_status: sample.record_status,
      party_customer: sample.party_customer,
      sign_party: sample.sign_party,
      sign_type: sample.sign_type,
    })
      ? 'customer'
      : 'logistics'
  }
  const steps = flows.filter((row) => row.esign_id === esignId).map((row) => row.sign_status)
  if (steps.some((status) => status.startsWith('深向-物流-客户'))) return 'customer'
  if (steps.some((status) => status.startsWith('深向-物流:'))) return 'logistics'
  if (steps.some((status) => status === '已完成签署')) return 'customer'
  return 'logistics'
}

/** 按电子签 ID 把流转拆成物流段 / 客户段。每次状态都保留，不合并行。 */
export function splitEsignFlows(flows: EsignFlow[], records: EsignKindHint[] = []) {
  const logistics: EsignFlow[] = []
  const customer: EsignFlow[] = []
  const kindById = new Map<string, 'customer' | 'logistics'>()
  for (const row of flows) {
    let kind = kindById.get(row.esign_id)
    if (!kind) {
      kind = kindOfEsignId(row.esign_id, records, flows)
      kindById.set(row.esign_id, kind)
    }
    if (kind === 'customer') {
      if (CUSTOMER_FLOW_STATUSES.has(row.sign_status)) customer.push(row)
    } else if (LOGISTICS_FLOW_STATUSES.has(row.sign_status)) {
      logistics.push(row)
    }
  }
  return { logistics, customer }
}

function uniqueByEsignId<T extends { esign_id?: string | null }>(rows: T[]): T[] {
  const map = new Map<string, T>()
  for (const row of rows) {
    const id = String(row.esign_id || '').trim()
    if (!id || map.has(id)) continue
    map.set(id, row)
  }
  return [...map.values()]
}

/** 该类型用于签署信息的那张单：优先未废弃；没有未废弃才用已废弃。 */
export function pickKindHeader<T extends EsignKindHint>(
  records: T[],
  flows: EsignFlow[],
  kind: 'logistics' | 'customer',
): T | null {
  const unique = uniqueByEsignId(records)
  const ofKind = unique.filter((row) => row.esign_id && kindOfEsignId(row.esign_id, unique, flows) === kind)
  const live = ofKind.filter((row) => !['已过期/已废弃', '已更换'].includes(String(row.sign_status || '')))
  const pool = live.length ? live : ofKind
  return pool.length ? pool[pool.length - 1] : null
}

/** 台账可见电子签里的承运商名称（去重） */
export function fetchEsignPartyCarriers(): Promise<string[]> {
  return get<string[]>('/esign-records/party-carriers')
}

/** 这台车的全部电子签流转，按时间从早到晚 */
export function fetchEsignFlow(vin: string): Promise<EsignFlow[]> {
  return get<EsignFlow[]>('/esign-records/flow', { vin })
}

/** 电子签台账分页列表（签 ID/任务号/VIN/申请号/签署状态筛选，行含任务状态/客户名称联查字段） */
export function listEsignRecords(query: EsignQuery = {}): Promise<PageResult<EsignRow>> {
  return get<PageResult<EsignRow>>('/esign-records', query as Record<string, unknown>)
}

/** 导出 Excel：按当前筛选条件导出全量（不分页） */
export function exportEsignRecords(query: EsignQuery = {}): Promise<string> {
  const params = { ...query } as Record<string, unknown>
  delete params.page
  delete params.size
  return download('/esign-records/export', params)
}
