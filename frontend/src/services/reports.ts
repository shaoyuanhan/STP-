import { download, get } from './http'

export interface MonthlyShippingRow {
  month: string
  total_tasks: number
  total_vins: number
  normal_tasks: number
  normal_vins: number
  abnormal_tasks: number
  abnormal_vins: number
}

export interface StatusCountRow {
  status: 'WAIT_DISPATCH' | 'DISPATCHED' | 'CARRIER_ACCEPTED' | 'PICKED' | 'OUTBOUND' | 'IN_TRANSIT' | 'ARRIVED' | 'FINISHED' | 'CANCELLED'
  tasks: number
  vins: number
}

export interface CarrierAssessmentRow {
  carrier_id: number | null
  carrier_name: string
  task_count: number
  on_time_count: number
  within_grace_count: number
  over_grace_count: number
  on_time_rate: string | null
}

export interface MonthSummary {
  month: string
  total_tasks: number
  total_vins: number
  punctual_tasks: number
  punctual_vins: number
  within_grace_tasks: number
  within_grace_vins: number
  over_grace_tasks: number
  over_grace_vins: number
}

export interface MonthOverview {
  month: string
  summary: MonthSummary
  statuses: StatusCountRow[]
}

export function getMonthOverview(month: string) {
  return get<MonthOverview>('/reports/overview', { month })
}

export function getMonthlyShipping(year: string) {
  return get<{ year: string; list: MonthlyShippingRow[] }>('/reports/shipping', { year })
}

export function getStatusCounts(month: string) {
  return get<{ month: string; list: StatusCountRow[] }>('/reports/status', { month })
}

/** 承运商月度考核。按到达月归属：仅统计当月到达（已到达/已完结）的任务，在途不计入。 */
export function getCarrierAssessment(month: string) {
  return get<{ month: string; list: CarrierAssessmentRow[] }>('/reports/carriers', { month })
}

export function exportCarrierAssessment(month: string) {
  return download('/reports/carriers/export', { month })
}

export interface WaybillMonthReport {
  month: string
  shipped: number
  wait_dispatch: number
  dispatched: number
  carrier_accepted: number
  picked: number
  outbound: number
  in_transit: number
  arrived: number
  finished: number
  cancelled: number
  punctual: number
  within_grace: number
  over_grace: number
  arrived_total: number
  on_time_rate: string | null
}

/** 不传月份时返回每个有数据的月份。发运按出库月，承运商考核按到达月。 */
export function getWaybillMonthReport(month?: string | null) {
  return get<{ month: string | null; list: WaybillMonthReport[] }>('/reports/waybills', month ? { month } : {})
}

export function exportWaybillMonthReport(month?: string | null) {
  return download('/reports/waybills/export', month ? { month } : {})
}
