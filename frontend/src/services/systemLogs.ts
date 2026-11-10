import { get } from './http'
import type { PageResult, SystemLogEntry, SystemLogQuery } from '@/types/api'

export function listSystemLogs(query: SystemLogQuery = {}): Promise<PageResult<SystemLogEntry>> {
  return get<PageResult<SystemLogEntry>>('/systemLogs', query as Record<string, unknown>)
}
