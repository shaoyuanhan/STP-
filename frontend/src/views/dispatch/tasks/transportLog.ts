/**
 * 发运任务详情「运输日志轴」展示规则（PRD：运输日志轴 V1.0）。
 *
 * 条目顺序固定为：结果态标题 → 来源 · 操作人 → 描述 → 时间。
 * 时间由调用方按 YYYY-MM-DD HH:mm:ss 格式化；这里只决定其余三行及是否展示。
 * 描述从 status_log.remark 整理，不改接口字段：
 *  - 派单至承运商：{名}            → 派单至：{名}
 *  - 批量派单（批次 {号}）至承运商 → 派单至：{名}（批次 {号}）
 *  - 改派：{原} → {新}，…          → 改派至：{新}，…
 *  - 取消派单原文保留（含取消原因、已同步狮桥取消）
 */

export interface TransportLogInput {
  id?: number
  from_status?: string | null
  to_status: string
  to_status_name?: string | null
  source?: string | null
  operator?: string | null
  remark?: string | null
  photos?: string | null
  create_time?: string | null
}

export interface TransportLogEntry {
  key: string
  title: string
  meta: string
  description: string
  photos: string[]
  timeRaw?: string | null
  type: 'success' | 'error'
}

/** 与 StatusTag 任务态一致的结果文案，优先于后端动作名（调度派单 / 取消派单，回退待派单） */
const RESULT_TITLES: Record<string, string> = {
  WAIT_DISPATCH: '待派单',
  DISPATCHED: '已派单',
  CARRIER_ACCEPTED: '承运商已接单',
  PICKED: '已提车',
  OUTBOUND: '已出库',
  IN_TRANSIT: '在途',
  ARRIVED: '已到达',
  FINISHED: '已完结',
  CANCELLED: '已取消',
  TERMINATING: '终止确认中',
  ABNORMAL_END: '异常结束',
}

/** 来源在前。STP/CRM/WMS 用系统代号，与日志轴示例「来源：STP」一致 */
const SOURCE_LABELS: Record<string, string> = {
  STP: 'STP',
  CRM: 'CRM',
  VDM: 'VDM',
  SQ: '狮桥物流',
  CARRIER: '承运商',
  WMS: 'WMS',
  DRIVER: '司机',
}

const PHOTO_URL_RE = /https?:\/\/[^\s；;，,]+/g
const IMG_EXT_RE = /\.(?:jpe?g|png|webp|gif|bmp)(?:\?\S*)?$/i

function clean(value: string | null | undefined): string {
  return (value ?? '').trim()
}

/** 纯入站触发（CRM 下发发运申请 / 生成待派单）不进入日志轴；手工建单 source=STP 保留展示 */
export function isInboundTriggerLog(log: TransportLogInput): boolean {
  if (clean(log.to_status_name) === 'CRM 下发发运申请') return true
  const from = clean(log.from_status)
  if (from) return false
  if (clean(log.source).toUpperCase() === 'CRM') return true
  const remark = log.remark ?? ''
  return /下发发运申请|接收\s*CRM\s*发运申请/.test(remark)
}

/** 提车照片：优先结构化 photos，历史数据再从 remark 提取图片链接 */
export function logPhotoUrls(log: TransportLogInput): string[] {
  if (log.photos) {
    try {
      const parsed = JSON.parse(log.photos)
      if (Array.isArray(parsed)) {
        return parsed
          .map((url) => String(url))
          .filter((url) => url.startsWith('/static/') || /^https?:\/\//i.test(url))
      }
    } catch {
      // 非 JSON 时走 remark 兜底
    }
  }
  if (!log.remark) return []
  return (log.remark.match(PHOTO_URL_RE) ?? []).filter((url) => IMG_EXT_RE.test(url))
}

function remarkText(log: TransportLogInput): string {
  const raw = clean(log.remark)
  if (!raw) return ''
  if (!logPhotoUrls(log).length) return raw
  return raw.replace(/[；;]\s*提车照片[:：][\s\S]*$/, '').trim()
}

function formatReassign(remark: string): string | null {
  const matched = remark.match(/^改派[:：]\s*(.+?)\s*(?:→|->)\s*(.+)$/)
  if (!matched) return null
  const rest = matched[2]
  const commaAt = rest.search(/[，,]/)
  if (commaAt === -1) {
    const carrier = rest.trim()
    return carrier ? `改派至：${carrier}` : null
  }
  const carrier = rest.slice(0, commaAt).trim()
  const extra = rest.slice(commaAt + 1).trim()
  if (!carrier) return null
  return extra ? `改派至：${carrier}，${extra}` : `改派至：${carrier}`
}

/** 描述行。派单 / 改派整理成「派单至 / 改派至」；其余流水原样放在元信息下方 */
export function logDescription(log: TransportLogInput): string {
  const remark = remarkText(log)
  if (!remark) return ''
  if (/^(派单至|改派至)[:：]/.test(remark)) return remark

  const batch = remark.match(/^批量派单（批次\s*([^）]+)）至承运商[:：]\s*(.+)$/)
  if (batch) {
    const batchNo = batch[1].trim()
    const carrier = batch[2].trim()
    if (carrier) return batchNo ? `派单至：${carrier}（批次 ${batchNo}）` : `派单至：${carrier}`
  }

  const dispatched = remark.match(/^派单至承运商[:：]\s*(.+)$/)
  if (dispatched && dispatched[1].trim()) return `派单至：${dispatched[1].trim()}`

  const reassignedCarrier = remark.match(/^改派至承运商[:：]\s*(.+)$/)
  if (reassignedCarrier && reassignedCarrier[1].trim()) return `改派至：${reassignedCarrier[1].trim()}`

  const reassigned = formatReassign(remark)
  if (reassigned) return reassigned

  return remark
}

export function logTitle(log: TransportLogInput): string {
  return RESULT_TITLES[log.to_status] || clean(log.to_status_name) || log.to_status || '状态更新'
}

/** 来源在前，操作人在后 */
export function logMeta(log: TransportLogInput, carrierName?: string | null): string {
  const source = clean(log.source)
  const operator = clean(log.operator)
  if (log.to_status === 'CARRIER_ACCEPTED') {
    const carrier = operator && operator !== '系统管理员' && operator !== '承运商'
      ? operator
      : clean(carrierName)
    if (carrier) return `来源：${carrier} · 操作人：${carrier}`
  }
  if (source === 'DRIVER') {
    const carrier = clean(carrierName)
    if (carrier) return `来源：${carrier} · 操作人：${carrier}`
  }
  const parts: string[] = []
  if (source) parts.push(`来源：${SOURCE_LABELS[source] ?? source}`)
  if (operator) parts.push(`操作人：${operator}`)
  return parts.join(' · ')
}

/** 保持接口返回的时间先后（详情接口 create_time 升序），只去掉入站触发 */
export function buildTransportLogs(logs: TransportLogInput[], carrierName?: string | null): TransportLogEntry[] {
  const entries: TransportLogEntry[] = []
  logs.forEach((log, index) => {
    if (isInboundTriggerLog(log)) return
    entries.push({
      key: log.id != null ? String(log.id) : `log-${index}`,
      title: logTitle(log),
      meta: logMeta(log, carrierName),
      description: logDescription(log),
      photos: logPhotoUrls(log),
      timeRaw: log.create_time,
      type: log.to_status === 'CANCELLED' ? 'error' : 'success',
    })
  })
  return entries
}
