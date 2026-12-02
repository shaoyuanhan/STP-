/**
 * 承运商接口（契约 5.2，/api/carriers，snake_case）
 *
 * 新增/编辑/停用启用统一返回完整信封 { code, message, data }：
 * 页面优先用后端 message 作为成功提示，message 为空或占位（'success'）时才用前端兜底文案。
 */

import { download, get, post, postEnvelope, request } from './http'
import type {
  ApiEnvelope,
  Carrier,
  CarrierFreightCalcResult,
  CarrierFreightRule,
  CarrierFreightRulesResult,
  CarrierPayload,
  CarrierQuery,
  PageResult,
} from '@/types/api'

/** 承运商分页列表（list 含 driver_count 关联启用司机数） */
export function listCarriers(query: CarrierQuery = {}): Promise<PageResult<Carrier>> {
  return get<PageResult<Carrier>>('/carriers', query as Record<string, unknown>)
}

/** 下拉用：按页把承运商取全。列表接口每页最多 100 条，只请求第 1 页会截断。 */
export async function listAllCarriers(query: Omit<CarrierQuery, 'page' | 'size'> = {}): Promise<Carrier[]> {
  const size = 100
  const first = await listCarriers({ ...query, page: 1, size })
  const carriers = [...(first.list ?? [])]
  const pages = Math.ceil(Number(first.total ?? carriers.length) / size)
  if (pages <= 1) return carriers
  const rest = await Promise.all(
    Array.from({ length: Math.min(pages, 20) - 1 }, (_, index) =>
      listCarriers({ ...query, page: index + 2, size }),
    ),
  )
  rest.forEach((page) => carriers.push(...(page.list ?? [])))
  return carriers
}

/** 承运商详情 */
export function getCarrier(id: number | string): Promise<Carrier> {
  return get<Carrier>(`/carriers/${id}`)
}

/** 全部合作中承运商（无分页） */
export function listEnabledCarriers(): Promise<Carrier[]> {
  return get<Carrier[]>('/carriers/enabled')
}

/** 导出 Excel：按当前筛选条件导出全量（不分页） */
export function exportCarriers(query: CarrierQuery = {}): Promise<string> {
  const params = { ...query } as Record<string, unknown>
  delete params.page
  delete params.size
  return download('/carriers/export', params)
}

/** 新增承运商（编码 CAR-XXX 自动生成；名称去重 A0002） */
export function createCarrier(payload: CarrierPayload): Promise<ApiEnvelope<Carrier>> {
  return postEnvelope<Carrier>('/carriers', payload)
}

/**
 * 编辑承运商（编码只读；名称改名校验去重）
 * 契约：联系人、电话、合作路线、备注可改，名称去重校验
 */
export function updateCarrier(id: number, payload: CarrierPayload): Promise<ApiEnvelope<Carrier>> {
  return request<ApiEnvelope<Carrier>>({
    url: `/carriers/${id}`,
    method: 'PUT',
    data: payload,
    envelope: true,
  })
}

/** 启用/停用（body: {status: 1|0}；停用后不可被派单、在途不受影响） */
export function updateCarrierStatus(id: number, status: 1 | 0): Promise<ApiEnvelope<Carrier>> {
  return request<ApiEnvelope<Carrier>>({
    url: `/carriers/${id}/status`,
    method: 'PUT',
    data: { status },
    envelope: true,
  })
}

/** 获取默认阶梯计费模板 */
export function getDefaultFreightRules(): Promise<CarrierFreightRule[]> {
  return get<CarrierFreightRule[]>('/carriers/freight-rules/default')
}

/** 保存默认阶梯计费模板 */
export function saveDefaultFreightRules(
  rules: CarrierFreightRule[],
): Promise<ApiEnvelope<CarrierFreightRule[]>> {
  return request<ApiEnvelope<CarrierFreightRule[]>>({
    url: '/carriers/freight-rules/default',
    method: 'PUT',
    data: { rules },
    envelope: true,
  })
}

/** 获取承运商计费标准 */
export function getCarrierFreightRules(id: number): Promise<CarrierFreightRulesResult> {
  return get<CarrierFreightRulesResult>(`/carriers/${id}/freight-rules`)
}

/** 保存承运商计费标准 */
export function saveCarrierFreightRules(
  id: number,
  rules: CarrierFreightRule[],
): Promise<ApiEnvelope<CarrierFreightRulesResult>> {
  return request<ApiEnvelope<CarrierFreightRulesResult>>({
    url: `/carriers/${id}/freight-rules`,
    method: 'PUT',
    data: { rules },
    envelope: true,
  })
}

/** 按承运商计费标准与里程试算计划运费 */
export function calculateCarrierFreight(
  id: number,
  payload: { mileage?: number | string; task_id?: number; rules?: CarrierFreightRule[] },
): Promise<CarrierFreightCalcResult> {
  return post<CarrierFreightCalcResult>(`/carriers/${id}/calculate-freight`, payload)
}
