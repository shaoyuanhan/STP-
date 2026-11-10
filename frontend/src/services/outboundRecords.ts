import { get, post } from './http'
import type {
  OutboundRetryRecord,
  OutboundRetryResult,
} from '@/types/api'

export function getOutboundRecord(id: number): Promise<OutboundRetryRecord> {
  return get<OutboundRetryRecord>(`/outboundRecords/${id}`)
}

export function retryOutboundRecord(id: number): Promise<OutboundRetryResult> {
  return post<OutboundRetryResult>(`/outboundRecords/${id}/retry`, {})
}
