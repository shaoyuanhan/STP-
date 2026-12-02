import { get } from './http'
import type { OperationLogDetail, PageResult, SystemLogEntry, SystemLogQuery } from '@/types/api'

export function listSystemLogs(query: SystemLogQuery = {}): Promise<PageResult<SystemLogEntry>> {
  return get<PageResult<SystemLogEntry>>('/systemLogs', query as Record<string, unknown>)
}

export function getOperationLog(id: number): Promise<OperationLogDetail> {
  return get<OperationLogDetail>(`/systemLogs/operations/${id}`)
}
