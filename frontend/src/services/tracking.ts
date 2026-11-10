/**
 * 在途监控接口（契约 5.5，/api/tracking，snake_case）
 */

import { get } from './http'
import type {
  PageResult,
  TrackingOverview,
  TrackingQuery,
  TrackingTask,
  TrackingTaskDetail,
} from '@/types/api'

/**
 * 未终态任务列表（scope=transit 仅在途；scope=history 运输完成：已到达+已完结）
 * 行内 latest_track 为最近一条位置回传
 */
export function listTrackingTasks(query: TrackingQuery = {}): Promise<PageResult<TrackingTask>> {
  return get<PageResult<TrackingTask>>('/tracking/tasks', { scope: 'transit', ...query } as Record<string, unknown>)
}

/** 已出库、在途的准点情况。已到达不计入。 */
export function getTransitTimeliness(): Promise<{ punctual: number; within_grace: number; over_grace: number }> {
  return get('/tracking/timeliness')
}

/** 全国态势：范围内全部运单 + 轨迹折线，用于全国地图总览 */
export function getTrackingOverview(scope: 'transit' | 'history'): Promise<TrackingOverview> {
  return get<TrackingOverview>('/tracking/overview', { scope })
}

/** 各视角运单数（随筛选联动，两视角按当前筛选条件分别计数），页签角标展示用 */
export function getTrackingCounts(query: TrackingQuery = {}): Promise<{ transit: number; history: number }> {
  return get<{ transit: number; history: number }>('/tracking/counts', query as Record<string, unknown>)
}

/** 运单详情（在途/运输完成，tracks 时间升序） */
export function getTrackingTask(id: number | string): Promise<TrackingTaskDetail> {
  return get<TrackingTaskDetail>(`/tracking/tasks/${id}`)
}
