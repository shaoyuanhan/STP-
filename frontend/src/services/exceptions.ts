import { get, postEnvelope } from './http'
import type {
  ApiEnvelope,
  PageResult,
  TransportException,
  TransportExceptionQuery,
  TransportExceptionReviewPayload,
} from '@/types/api'

export function listTransportExceptions(
  query: TransportExceptionQuery = {},
): Promise<PageResult<TransportException>> {
  return get<PageResult<TransportException>>('/transport-exceptions', query as Record<string, unknown>)
}

export function reviewTransportException(
  id: number,
  payload: TransportExceptionReviewPayload,
): Promise<ApiEnvelope<TransportException>> {
  return postEnvelope<TransportException>(`/transport-exceptions/${id}/review`, payload)
}
