/**
 * 系统里程展示：
 * 上游（CRM）下发且起终点未改过、上游计划里程有效时，取上游原值；
 * 上游无值（手工单 / VDM 验证车 / 未传）或起终点已改过时，取 STP 导航里程。
 */
function positiveKm(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const km = Number(value)
  return Number.isFinite(km) && km > 0 ? km : null
}

export function planDisplayKm(task: {
  task_source?: string | null
  mileage?: unknown
  route_mileage?: unknown
  endpoints_changed?: unknown
} | null | undefined): number | null {
  if (!task) return null
  const planned = positiveKm(task.mileage)
  const route = positiveKm(task.route_mileage)
  const changed = Number(task.endpoints_changed) === 1
  const noUpstream = task.task_source === 'MANUAL' || task.task_source === 'VDM'
  if (!noUpstream && !changed && planned != null) return planned
  if (route != null) return route
  return planned
}
