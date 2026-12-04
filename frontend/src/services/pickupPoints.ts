import { get, postEnvelope, request } from './http'
import type {
  ApiEnvelope,
  PageResult,
  PickupPoint,
  PickupPointPayload,
  PickupPointQuery,
  RegionOption,
} from '@/types/api'

export function listPickupPoints(query: PickupPointQuery = {}): Promise<PageResult<PickupPoint>> {
  return get<PageResult<PickupPoint>>('/pickup-points', query as Record<string, unknown>)
}

export function listEnabledPickupPoints(): Promise<PickupPoint[]> {
  return get<PickupPoint[]>('/pickup-points/enabled')
}

export function listPickupPointRegions(): Promise<RegionOption[]> {
  return get<RegionOption[]>('/pickup-points/regions')
}

export function createPickupPoint(payload: PickupPointPayload): Promise<ApiEnvelope<PickupPoint>> {
  return postEnvelope<PickupPoint>('/pickup-points', payload)
}

export function updatePickupPoint(
  id: number,
  payload: PickupPointPayload,
): Promise<ApiEnvelope<PickupPoint>> {
  return request<ApiEnvelope<PickupPoint>>({
    url: `/pickup-points/${id}`,
    method: 'PUT',
    data: payload,
    envelope: true,
  })
}

export function deletePickupPoint(id: number): Promise<ApiEnvelope<{ id: number }>> {
  return request<ApiEnvelope<{ id: number }>>({
    url: `/pickup-points/${id}`,
    method: 'DELETE',
    envelope: true,
  })
}
