/** 报表页共用：上海当前年月，与后端出库月份筛选一致。 */

export const TOTAL_COLOR = '#1890ff'
export const NORMAL_COLOR = '#18a058'
export const ABNORMAL_COLOR = '#d03050'
export const WARN_COLOR = '#f0a020'

export function currentYear() {
  return String(new Date().getFullYear())
}

export function currentMonth() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

export function monthLabel(month: string) {
  const value = Number(month.slice(5, 7))
  return `${value}月`
}
