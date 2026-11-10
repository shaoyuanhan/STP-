import { get } from './http'
import type { InboundCallLog } from '@/types/api'

export function getInboundCall(id: number): Promise<InboundCallLog> {
  return get<InboundCallLog>(`/inboundLogs/${id}`)
}
