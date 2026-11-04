/**
 * 运输日志轴展示规则检查（不依赖测试框架）。
 * node --experimental-strip-types frontend/scripts/check-transport-log.ts
 */
import { buildTransportLogs } from '../src/views/dispatch/tasks/transportLog.ts'
import type { TransportLogInput } from '../src/views/dispatch/tasks/transportLog.ts'

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

const logs: TransportLogInput[] = [
  {
    id: 1,
    from_status: null,
    to_status: 'WAIT_DISPATCH',
    to_status_name: 'CRM 下发发运申请',
    source: 'CRM',
    operator: 'CRM 系统',
    remark: '接收CRM发运申请，生成待派单任务（VIN LZXBCGH48P1D30001）',
    create_time: '2026-10-22 13:31:03',
  },
  {
    id: 2,
    from_status: 'WAIT_DISPATCH',
    to_status: 'DISPATCHED',
    to_status_name: '调度派单',
    source: 'STP',
    operator: '系统管理员',
    remark: '派单至承运商：顺丰整车物流',
    create_time: '2026-10-22 15:54:24',
  },
  {
    id: 3,
    from_status: 'DISPATCHED',
    to_status: 'WAIT_DISPATCH',
    to_status_name: '取消派单，回退待派单',
    source: 'STP',
    operator: '系统管理员',
    remark: '取消派单：调度调整——无法承运改物料，已同步狮桥取消',
    create_time: '2026-10-22 15:55:20',
  },
  {
    id: 4,
    from_status: 'DISPATCHED',
    to_status: 'DISPATCHED',
    to_status_name: '调度派单',
    source: 'STP',
    operator: '韩震',
    remark: '改派：顺丰整车物流 → 安捷整车运输有限公司，原派单已同步狮桥取消并重新下发',
    create_time: '2026-10-27 14:27:41',
  },
  {
    id: 5,
    from_status: 'WAIT_DISPATCH',
    to_status: 'DISPATCHED',
    to_status_name: '调度派单',
    source: 'STP',
    operator: '系统管理员',
    remark: '批量派单（批次 PD202610280001）至承运商：顺丰整车物流',
    create_time: '2026-10-28 13:53:07',
  },
  {
    id: 6,
    from_status: 'DISPATCHED',
    to_status: 'WAIT_DISPATCH',
    to_status_name: '取消派单，回退待派单',
    source: 'STP',
    operator: '韩震',
    remark: '取消派单：承运商无法履约',
    create_time: '2026-10-30 11:02:03',
  },
  {
    id: 7,
    from_status: 'DISPATCHED',
    to_status: 'DISPATCHED',
    source: 'STP',
    operator: '韩震',
    remark: '改派至：狮桥集团',
    create_time: '2026-10-30 11:14:10',
  },
  {
    id: 8,
    from_status: 'CARRIER_ACCEPTED',
    to_status: 'PICKED',
    to_status_name: '司机提车发运',
    source: 'DRIVER',
    operator: '王师傅',
    remark: '司机确认提车，上传 1 张照片；提车照片：https://cdn.example.com/pickup.jpg',
    photos: JSON.stringify(['/static/pickup.jpg']),
    create_time: '2026-10-30 12:00:00',
  },
  {
    id: 9,
    from_status: 'ARRIVED',
    to_status: 'CANCELLED',
    to_status_name: 'CRM 取消',
    source: 'CRM',
    operator: 'CRM 系统',
    remark: 'CRM同步取消：客户撤单，0 条待签署电子签置为已取消',
    create_time: '2026-10-30 18:00:00',
  },
]

const entries = buildTransportLogs(logs)

assert(entries.length === 8, `入站节点应被去掉，实际 ${entries.length} 条`)
assert(!entries.some((item) => item.title.includes('CRM 下发') || item.description.includes('下发发运申请')), '不得展示 CRM 下发发运申请')
assert(entries.map((item) => item.key).join(',') === '2,3,4,5,6,7,8,9', '保留原时间先后，不倒序')

const dispatch = entries[0]
assert(dispatch.title === '已派单', `派单标题应为已派单，实际 ${dispatch.title}`)
assert(dispatch.meta === '来源：STP · 操作人：系统管理员', `元信息顺序错误：${dispatch.meta}`)
assert(dispatch.description === '派单至：顺丰整车物流', `派单描述错误：${dispatch.description}`)
assert(!dispatch.title.includes('调度派单'), '标题不用动作名')

const cancel = entries[1]
assert(cancel.title === '待派单', `取消回退标题应为待派单，实际 ${cancel.title}`)
assert(cancel.meta.startsWith('来源：') && cancel.meta.indexOf('来源：') < cancel.meta.indexOf('操作人：'), '来源必须在操作人之前')
assert(cancel.description.includes('调度调整'), '取消描述须含原因')
assert(cancel.description.includes('已同步狮桥取消'), '取消描述须体现狮桥同步')
assert(!cancel.description.startsWith('操作人'), '描述不能回到操作人行')

const reassign = entries[2]
assert(reassign.title === '已派单', '改派沿用已派单')
assert(reassign.description.startsWith('改派至：安捷整车运输有限公司'), `改派描述错误：${reassign.description}`)
assert(reassign.description.includes('原派单已同步狮桥取消并重新下发'), '改派同步信息保留')

const batch = entries[3]
assert(batch.description === '派单至：顺丰整车物流（批次 PD202610280001）', `批量描述错误：${batch.description}`)
assert(batch.description.includes('批次 PD202610280001'), '批量须含批号')

const plainCancel = entries[4]
assert(plainCancel.title === '待派单', '开发侧取消标题为待派单')
assert(plainCancel.description === '取消派单：承运商无法履约', '已是原因描述时原样展示')
assert(plainCancel.meta === '来源：STP · 操作人：韩震', `开发侧元信息错误：${plainCancel.meta}`)

const formattedReassign = entries[5]
assert(formattedReassign.description === '改派至：狮桥集团', '已是改派至描述时原样展示')

const pickup = entries[6]
assert(pickup.title === '已提车', `其他节点用结果态，实际 ${pickup.title}`)
assert(pickup.meta === '来源：司机 · 操作人：王师傅', `司机来源文案错误：${pickup.meta}`)
assert(!pickup.description.includes('https://'), '描述不重复照片链接')
assert(pickup.description.includes('司机确认提车'), '其他流水描述保留')
assert(pickup.photos[0] === '/static/pickup.jpg', '结构化照片仍展示')

const crmCancel = entries[7]
assert(crmCancel.title === '已取消', 'CRM 取消运单仍要展示')
assert(crmCancel.type === 'error', '取消终态用 error')
assert(crmCancel.description.includes('客户撤单'), 'CRM 取消原因保留')

for (const item of entries) {
  const lines = [item.title, item.meta, item.description].filter(Boolean)
  if (item.meta && item.description) {
    assert(lines.indexOf(item.meta) < lines.indexOf(item.description), `描述必须在元信息下方：${item.key}`)
  }
  assert(!item.meta.startsWith('操作人'), `不得再以操作人开头：${item.meta}`)
}

const onlyInbound = buildTransportLogs([logs[0]])
assert(onlyInbound.length === 0, '仅有入站节点时日志轴为空')

// 测试环境任务 FY202610230002 的真实流水（截图仍是旧时间轴）
const tested = buildTransportLogs([
  {
    id: 11,
    from_status: null,
    to_status: 'WAIT_DISPATCH',
    to_status_name: 'CRM 下发发运申请',
    source: 'CRM',
    operator: 'CRM-张三',
    remark: '接收CRM发运申请，生成待派单任务（VIN LZXBCGH48P1D30002，订单号 SO20261023-002）',
    create_time: '2026-10-23 08:50:56',
  },
  {
    id: 12,
    from_status: 'WAIT_DISPATCH',
    to_status: 'DISPATCHED',
    to_status_name: '调度派单',
    source: 'STP',
    operator: '系统管理员',
    remark: '派单至承运商：顺丰整车物流',
    create_time: '2026-10-23 14:19:30',
  },
  {
    id: 13,
    from_status: 'DISPATCHED',
    to_status: 'CARRIER_ACCEPTED',
    to_status_name: '承运商接单 / 分配司机',
    source: 'CARRIER',
    operator: '系统管理员',
    remark: '承运商确认接单，指派司机：吴春雷（+861391110008）',
    create_time: '2026-10-23 14:20:14',
  },
  {
    id: 14,
    from_status: 'CARRIER_ACCEPTED',
    to_status: 'PICKED',
    to_status_name: '司机提车发运',
    source: 'DRIVER',
    operator: '吴春雷',
    remark: '司机确认提车，上传 4 张照片',
    create_time: '2026-10-23 14:20:34',
  },
  {
    id: 15,
    from_status: 'PICKED',
    to_status: 'OUTBOUND',
    to_status_name: 'WMS 出库',
    source: 'WMS',
    operator: 'WMS 系统',
    remark: 'WMS出库回传，车辆已出库',
    create_time: '2026-10-23 14:21:04',
  },
  {
    id: 16,
    from_status: 'OUTBOUND',
    to_status: 'IN_TRANSIT',
    to_status_name: '在途运输',
    source: 'WMS',
    operator: 'WMS 系统',
    remark: '出库完成，车辆已进入在途运输',
    create_time: '2026-10-23 14:21:04',
  },
], '顺丰整车物流')
assert(tested.length === 5, `FY202610230002 应去掉 CRM 入站，实际 ${tested.length} 条`)
assert(tested.map((item) => item.title).join(' / ') === '已派单 / 承运商已接单 / 已提车 / 已出库 / 在途', tested.map((item) => item.title).join(' / '))
assert(tested[0].meta === '来源：STP · 操作人：系统管理员' && tested[0].description === '派单至：顺丰整车物流', '派单行顺序或描述不对')
assert(tested[1].meta === '来源：顺丰整车物流 · 操作人：顺丰整车物流', `接单来源与操作人应为实际承运商，实际 ${tested[1].meta}`)
assert(tested[2].meta === '来源：顺丰整车物流 · 操作人：顺丰整车物流', `司机节点应显示所属承运商，实际 ${tested[2].meta}`)
assert(tested.every((item) => item.meta.startsWith('来源：') && !item.description.includes('操作人：')), '来源在前，描述不含操作人行')

const driverEntries = buildTransportLogs(['PICKED', 'ARRIVED', 'FINISHED'].map((status, index) => ({
  id: 20 + index,
  from_status: status,
  to_status: status,
  source: 'DRIVER',
  operator: '吴春雷',
  remark: '司机操作描述',
})), '顺丰整车物流')
assert(
  driverEntries.every((item) => item.meta === '来源：顺丰整车物流 · 操作人：顺丰整车物流'),
  '提车、到达、完结的来源与操作人都应显示所属承运商',
)
assert(driverEntries.every((item) => item.description === '司机操作描述'), '司机操作描述应保留')

console.log(`transport log axis checks passed (${entries.length} entries)`)
