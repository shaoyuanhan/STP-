/**
 * 计划里程展示：
 * CRM 单仍是首次下发、起终点没改过时，用 CRM 计划里程。
 * 起终点改过之后用两端之间的导航里程。手工单没有 CRM 计划里程，直接用导航里程。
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
  const manual = task.task_source === 'MANUAL'
  if (!manual && !changed && planned != null) return planned
  if (route != null) return route
  return planned
}
