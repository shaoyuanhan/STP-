/**
 * STP 智能运输管理平台 · 接口类型定义
 *
 * 依据 docs/api-contract.md（统一契约 v2）：
 *  - 第 2 节：统一响应信封 { code, message, data }，code === '00000' 成功
 *  - 第 4 节：数据库实体（内部接口字段 snake_case）
 *  - 第 5 节：内部管理接口（/api，snake_case）
 *  - 第 6 节：外部接口（/api/external，camelCase）
 *
 * 注意：金额为 DECIMAL(12,2)，mysql2 可能以字符串返回，
 *       展示/计算前请使用 utils/format.ts 的 money() 做 Number() 归一。
 */

// ---------------------------------------------------------------------------
// 统一响应与分页
// ---------------------------------------------------------------------------

/** 统一响应信封（契约第 2 节） */
export interface ApiEnvelope<T> {
  code: string
  message: string
  data: T
}

/** 分页请求参数（?page=1&size=10） */
export interface PageQuery {
  page?: number
  size?: number
}

/** 分页响应 data：{ list, total, page, size } */
export interface PageResult<T> {
  list: T[]
  total: number
  page?: number
  size?: number
}

// ---------------------------------------------------------------------------
// 枚举与常量
// ---------------------------------------------------------------------------

/** 任务状态（契约 3.1 状态机） */
export type TaskStatus =
  | 'WAIT_DISPATCH' // 待派单
  | 'DISPATCHED' // 已派单
  | 'CARRIER_ACCEPTED' // 承运商已接单
  | 'OUTBOUND' // 已出库
  | 'PICKED' // 已提车
  | 'IN_TRANSIT' // 在途
  | 'ARRIVED' // 已到达
  | 'FINISHED' // 已完结
  | 'CANCELLED' // 已取消
  | 'TERMINATING' // 终止确认中（等待承运商回传产生运费）
  | 'ABNORMAL_END' // 异常结束

/** 任务状态全集（线性主链 + 终态） */
export const TASK_STATUSES: TaskStatus[] = [
  'WAIT_DISPATCH',
  'DISPATCHED',
  'CARRIER_ACCEPTED',
  'PICKED',
  'OUTBOUND',
  'IN_TRANSIT',
  'ARRIVED',
  'FINISHED',
  'CANCELLED',
  'TERMINATING',
  'ABNORMAL_END',
]

export const PRE_ARRIVAL_TASK_STATUSES: TaskStatus[] = [
  'WAIT_DISPATCH',
  'DISPATCHED',
  'CARRIER_ACCEPTED',
  'PICKED',
  'OUTBOUND',
  'IN_TRANSIT',
]

export function isPreArrivalTaskStatus(status?: string | null): status is TaskStatus {
  return PRE_ARRIVAL_TASK_STATUSES.some(value => value === status)
}

/** 承运商状态（tinyint：1 合作中 / 0 已停用） */
export type CarrierStatus = 1 | 0

/** 司机状态（tinyint：1 启用 / 0 停用） */
export type DriverStatus = 1 | 0

/** 司机来源（tinyint：1 自建 / 2 狮桥同步） */
export type DriverSource = 1 | 2

/** 运费对账状态（tinyint：0 待对账 / 1 已对账） */
export type ReconcileStatus = 0 | 1

/** 电子签签署状态。没有深向-客户档。 */
export type EsignStatus =
  | '未签署'
  | '深向-物流:待物流签署'
  | '深向-物流:已完成签署'
  | '深向-物流-客户:待客户签署'
  | '深向-物流-客户:待物流签署'
  | '已完成签署'
  | '已过期/已废弃'

/** 任务当前允许的操作（后端按状态计算，契约 3.1） */
export type TaskAllowedAction =
  | 'DISPATCH'
  | 'BATCH_DISPATCH'
  | 'EDIT_ROUTE'
  | 'CANCEL_DISPATCH'
  | 'REASSIGN'
  | 'CANCEL_TASK'

/** 派单记录动作（dispatch_record.action） */
export type DispatchRecordAction = 'DISPATCH' | 'REASSIGN' | 'CANCEL_DISPATCH'

/** 外部状态回传公共定位字段（接口 #12，四个接口共用） */
export type ExternalTaskRef = {
  /** 一车一单定位，优先于 taskNo / applyNo */
  orderNo?: string
  applyNo?: string
  taskNo?: string
  /** 回传承运商名称，须与任务当前承运商一致，不传按狮桥物流留痕 */
  carrierName?: string
}

/** 状态日志来源（task_status_log.source） */
export type StatusLogSource = 'STP' | 'CRM' | 'SQ' | 'CARRIER' | 'WMS' | 'DRIVER'

/** 取消派单原因（契约 3.1 / 字典 cancelReasons） */
export const CANCEL_DISPATCH_REASONS: string[] = ['承运商无法履约', '调度调整', '其他']

/** 数据权限。 */
export type DataScope = 'ALL' | 'TRIAL_ONLY' | 'DELIVERY_ONLY' | 'VALIDATION_ONLY'

export type TaskType = 'DELIVERY' | 'TRIAL' | 'VALIDATION'

// ---------------------------------------------------------------------------
// 字典
// ---------------------------------------------------------------------------

export interface DictOption {
  value: string | number
  label: string
}

/** GET /api/dictionaries 响应（契约 5.1） */
export interface Dictionaries {
  taskStatus: DictOption[]
  carrierStatus: DictOption[]
  driverStatus: DictOption[]
  driverSource: DictOption[]
  reconcileStatus: DictOption[]
  esignStatus: DictOption[]
  taskType: DictOption[]
  cancelReasons: string[]
}

// ---------------------------------------------------------------------------
// 通用实体字段
// ---------------------------------------------------------------------------

/** 审计字段（所有表统一，契约 4） */
export interface AuditFields {
  id?: number
  create_id?: number | string | null
  create_name?: string | null
  create_time?: string | null
  update_id?: number | string | null
  update_name?: string | null
  update_time?: string | null
  /** 逻辑删除标记（0/1），查询已过滤 */
  deleted?: number
}

/** 金额字段（DECIMAL 可能以字符串返回） */
export type MoneyValue = number | string | null | undefined

// ---------------------------------------------------------------------------
// 承运商
// ---------------------------------------------------------------------------

/** 承运商实体 */
export interface Carrier extends AuditFields {
  id: number
  carrier_code: string
  /** 第三方承运商ID（外部系统主键，派单/回传可用其定位） */
  external_carrier_id?: string | null
  carrier_name: string
  contact_person: string
  contact_phone: string
  cooperation_routes?: string | null
  remark?: string | null
  status: CarrierStatus
  /** 关联启用司机数（列表接口返回） */
  driver_count?: number
  /** 已出库、在途任务数 */
  transit_total?: number
  /** 在途里的晚点，不含已到达 */
  transit_late?: number
  /** 在途里的超时，不含已到达 */
  transit_over?: number
  arrived_total?: number
  arrived_punctual?: number
  /** 已到达、已完结里的晚点 */
  arrived_late?: number
  arrived_over?: number
  /** 准点 / 已到达 */
  on_time_rate?: string | null
  /** 详情按在途、到达拆开的任务号 */
  task_groups?: {
    transit: string[]
    transit_late: string[]
    transit_over: string[]
    arrived_punctual: string[]
    arrived_late: string[]
    arrived_over: string[]
  }
}

/** 新增/编辑承运商请求体（契约 5.2；编码后端生成只读） */
export interface CarrierPayload {
  carrier_name: string
  external_carrier_id?: string | null
  contact_person: string
  contact_phone: string
  cooperation_routes?: string | null
  remark?: string | null
}

export interface CarrierQuery extends PageQuery {
  carrier_name?: string
  carrier_code?: string
  contact_person?: string
  contact_phone?: string
  external_carrier_id?: string
  status?: CarrierStatus | '' | null
}

/** 承运商里程阶梯运费规则 */
export interface CarrierFreightRule {
  id?: number
  carrier_id?: number
  min_mileage: number
  max_mileage: number | null
  unit_price: number
  sort_order?: number
  rule_label?: string
}

export interface CarrierFreightRulesResult {
  carrier_id: number
  carrier_name: string
  rules: CarrierFreightRule[]
}

export interface CarrierFreightCalcResult {
  configured: boolean
  carrier_id: number
  carrier_name: string
  mileage: number
  unit_price: number | null
  min_mileage?: number
  max_mileage?: number | null
  rule_label: string | null
  plan_freight: number | null
}

// ---------------------------------------------------------------------------
// 系统日志（/api/outboundRecords，内容口径为外呼调用记录，对齐正式环境 outbound_retry_record 表）
// ---------------------------------------------------------------------------

export interface OutboundRetryRecord {
  id: number
  bizType: string
  bizNo: string
  targetSystem: string
  requestUrl?: string | null
  requestBody?: string | null
  responseBody?: string | null
  retryCount: number
  maxRetryCount: number
  nextRetryTime?: string | null
  status: 'WAIT' | 'SUCCESS' | 'FAIL'
  lastError?: string | null
  createId?: number | null
  createName?: string | null
  createAt: string
  updateId?: number | null
  updateName?: string | null
  updateAt: string
  carrierId?: number | null
  canRetry?: boolean
  retryDisabledReason?: string | null
}

export interface OutboundRetryResult {
  result_status: 'SUCCESS' | 'FAIL' | 'WAIT'
  retry_count: number
  message: string
}

// 系统日志 · 入站调用（/api/inboundLogs，上游系统调用 STP 接口的日志，只查不可重试）

export interface InboundCallLog {
  id: number
  sourceSystem: string
  sourceSystemLabel: string
  apiPath: string
  apiName?: string | null
  bizType?: string | null
  bizTypeLabel?: string | null
  bizNo?: string | null
  requestBody?: string | null
  responseBody?: string | null
  resultStatus: 'SUCCESS' | 'FAIL'
  resultStatusLabel: string
  errorMessage?: string | null
  duration?: number | null
  sourceIp?: string | null
  createAt: string
}

// 系统日志 · 平台内部操作（/api/systemLogs/operations/:id，只查不可重试）

export interface OperationLogDetail {
  id: number
  direction: 'INTERNAL'
  directionLabel: string
  bizType: string
  bizTypeLabel: string
  bizName: string
  bizNo?: string | null
  operator?: string | null
  requestBody?: string | null
  responseBody?: string | null
  resultStatus: 'SUCCESS' | 'FAIL'
  resultStatusLabel: string
  errorMessage?: string | null
  duration?: number | null
  sourceIp?: string | null
  createAt: string
}

// 系统日志统一列表（外呼记录＋入站调用＋平台操作合并，一个业务单号可检索全链路）

export interface SystemLogEntry {
  id: number
  direction: 'OUTBOUND' | 'INBOUND' | 'INTERNAL'
  directionLabel: string
  bizType: string
  bizTypeLabel: string
  bizNo?: string | null
  taskType?: string | null
  taskTypeLabel?: string | null
  vin?: string | null
  sourceSystem: string
  sourceSystemLabel: string
  targetSystem: string
  targetSystemLabel: string
  resultStatus: string
  resultStatusLabel: string
  errorText?: string | null
  createAt: string
  retryCount?: number | null
  maxRetryCount?: number | null
  nextRetryTime?: string | null
  requestUrl?: string | null
  createName?: string | null
  canRetry?: boolean
  retryDisabledReason?: string | null
  apiPath?: string | null
  apiName?: string | null
  duration?: number | null
  sourceIp?: string | null
}

export interface SystemLogQuery extends PageQuery {
  direction?: string | null
  bizNo?: string
  bizType?: string | null
  sourceSystem?: string | null
  targetSystem?: string | null
  result?: string | null
  startTime?: string
  endTime?: string
}

// ---------------------------------------------------------------------------
// 发运地点（提车点）
// ---------------------------------------------------------------------------

export interface PickupPoint extends AuditFields {
  id: number
  factory: string
  point_name: string
  province: string
  city: string
  district: string
  city_code: string
  address: string
  contact_name: string
  contact_phone: string
  remark?: string | null
}

export interface PickupPointPayload {
  factory: string
  point_name: string
  province: string
  city: string
  district: string
  city_code: string
  address: string
  contact_name: string
  contact_phone: string
  remark?: string
}

export interface PickupPointQuery extends PageQuery {
  factory?: string
  point_name?: string
  province?: string
  city?: string
  contact_name?: string
}

export interface RegionOption {
  label: string
  value: string
  children?: RegionOption[]
}

// ---------------------------------------------------------------------------
// 司机
// ---------------------------------------------------------------------------

/** 司机实体 */
export interface Driver extends AuditFields {
  id: number
  /** 下拉接口别名与新增请求体用 name；列表行字段是 driver_name */
  name?: string
  driver_name?: string
  /** 第三方司机ID（外部系统主键，接单/回传可用其定位） */
  external_driver_id?: string | null
  phone: string
  /** 身份证号（承运商内唯一，姓名/身份证不可改） */
  id_card: string
  /** 所属承运商ID（司机档案归属唯一承运商） */
  carrier_id: number
  license_no?: string | null
  license_type?: string | null
  license_valid_from?: string | null
  license_valid_to?: string | null
  source: DriverSource
  status: DriverStatus
  /** 所属承运商名（后端 LEFT JOIN carrier 带出） */
  carrier_name?: string | null
  remark?: string | null
}

/** 新增/编辑司机请求体（契约 5.3；source=1 自建） */
export interface DriverPayload {
  name: string
  external_driver_id?: string | null
  phone: string
  id_card: string
  license_no?: string | null
  license_type?: string | null
  license_valid_from?: string | null
  license_valid_to?: string | null
  /** 所属承运商ID，必填 */
  carrier_id: number | null
  remark?: string | null
}

export interface DriverQuery extends PageQuery {
  driver_name?: string
  phone?: string
  id_card?: string
  license_no?: string
  external_driver_id?: string
  carrier_id?: number | '' | null
  status?: DriverStatus | '' | null
}

/** Excel 导入逐行处理结果 */
export interface DriverImportRowResult {
  /** Excel 行号（含表头） */
  row: number
  success: boolean
  code: string
  message: string
  driverId?: number
}

/** POST /api/drivers/import 响应 */
export interface DriverImportResult {
  total: number
  success: number
  failed: number
  results: DriverImportRowResult[]
}

/** GET /api/drivers/options 返回项（狮桥接单模拟用） */
export interface DriverOption {
  id: number
  name: string
  phone: string
  license_type?: string | null
}

// ---------------------------------------------------------------------------
// 发运任务
// ---------------------------------------------------------------------------

/** 任务列表行（契约 5.4） */
export interface ShippingTaskListItem extends AuditFields {
  id: number
  task_no: string
  apply_no?: string | null
  /** 订单号：一车一单唯一标识（CRM 下发，全局唯一） */
  order_no?: string | null
  /** 承运商接单返回的第三方运输单号 */
  transport_no?: string | null
  customer_name: string
  /** GROUP_CONCAT 顿号连接 */
  vins?: string
  vehicle_models?: string | null
  ship_location?: string | null
  pickup_address?: string | null
  delivery_address?: string | null
  carrier_name?: string | null
  driver_name?: string | null
  plan_freight?: MoneyValue
  crm_plan_freight?: MoneyValue
  endpoints_changed?: number
  /** CRM 计划里程 km（CRM 发运申请下发，不被地址编辑或到达回写覆盖） */
  mileage?: number | string | null
  /** 路线预算里程 km（初始取 CRM 计划里程，起终点编辑后按最新坐标重算并用于预测到达） */
  route_mileage?: number | string | null
  /** 实际里程 km（按任务起点与到达坐标计算） */
  actual_mileage?: number | string | null
  customer_expected_pickup_time?: string | null
  plan_pickup_date?: string | null
  estimated_arrive_time?: string | null
  /** 派单时按公式计算的系统预计到达时间 */
  system_estimated_arrive_time?: string | null
  outbound_date?: string | null
  ship_time?: string | null
  arrive_time?: string | null
  /** 完结时间，司机点击完结 */
  finish_time?: string | null
  /** 取消时间 */
  cancel_time?: string | null
  /** 预测到达时间（任务创建时由后端按里程公式落库） */
  predicted_arrive_time?: string | null
  /** 预计剩余时间，分钟（后端按导航里程折算；已完结为空） */
  remaining_minutes?: number | null
  /** 延期分钟：实际到达晚于预测到达才有值，未延期为空 */
  delay_minutes?: number | null
  /** 准点情况，查询时计算，不落库 */
  timeliness?: 'PUNCTUAL' | 'WITHIN_GRACE' | 'OVER_GRACE' | null
  /** 任务来源：CRM 下发 / 手工创建 / VDM 下发 */
  task_source?: 'CRM' | 'MANUAL' | 'VDM' | null
  /** 业务类型：整车销售 / 试用车 / 验证车，与任务来源正交 */
  task_type?: TaskType | null
  /** 1 提车后通知 CRM 建签，0 免创建 */
  need_esign?: number | null
  status: TaskStatus
  /** 乐观锁版本，派单/取消派单/改派必传 */
  version: number
}

/** 任务 head 实体（详情里 task 全字段） */
export interface ShippingTask extends ShippingTaskListItem {
  region?: string | null
  sales_person?: string | null
  sales_phone?: string | null
  delivery_area?: string | null
  receiver_name?: string | null
  receiver_phone?: string | null
  factory?: string | null
  storage_location?: string | null
  ship_method?: string | null
  /** VDM 运送方式：1-人工驾送，2-物流托运 */
  transport_mode?: number | null
  /** VDM 申请时间 / 申请人 / 申请人ID */
  apply_time?: string | null
  applicant_name?: string | null
  applicant_id?: string | null
  /** 物流托运承运车牌号（狮桥接单回传） */
  carrier_plate_no?: string | null
  /** 提车/到达当前生效照片 URL 列表（JSON 字符串或数组） */
  pickup_photos?: string[] | string | null
  arrive_photos?: string[] | string | null
  /** 提车地区（CRM 发运申请下发，格式：省|市|区） */
  pickup_area?: string | null
  /** 提车详细地址（CRM 发运申请下发） */
  pickup_address?: string | null
  /** 提车联系人（CRM 发运申请下发） */
  pickup_contact?: string | null
  /** 提车联系电话（CRM 发运申请下发） */
  pickup_phone?: string | null
  ship_location?: string | null
  carrier_id?: number | null
  driver_id?: number | null
  driver_phone?: string | null
  driver_license_no?: string | null
  plan_freight?: MoneyValue
  crm_plan_freight?: MoneyValue
  carrier_reported_freight?: MoneyValue
  actual_calc_freight?: MoneyValue
  actual_freight?: MoneyValue
  actual_mileage?: number | string | null
  carrier_reported_mileage?: number | string | null
  actual_start_address?: string | null
  actual_start_longitude?: number | string | null
  actual_start_latitude?: number | string | null
  actual_end_address?: string | null
  actual_end_longitude?: number | string | null
  actual_end_latitude?: number | string | null
  exception_fee?: MoneyValue
  exception_desc?: string | null
  start_longitude?: number | string | null
  start_latitude?: number | string | null
  end_longitude?: number | string | null
  end_latitude?: number | string | null
  finish_time?: string | null
  cancel_reason?: string | null
  cancel_time?: string | null
  abnormal_end_reason?: string | null
  abnormal_end_time?: string | null
  abnormal_end_photos?: string[] | string | null
  remark?: string | null
}

/** 任务车辆明细（一车一单：每个任务仅 1 台车，head.plan_freight 即该车计划运费） */
export interface ShippingTaskVehicle {
  id?: number
  task_id?: number
  task_no?: string
  vin: string
  internal_no?: string | null
  vehicle_form?: string | null
  current_warehouse?: string | null
  vehicle_owner?: string | null
  vehicle_status?: string | null
  plate_no?: string | null
  order_no?: string | null
  report_no?: string | null
  plan_freight?: MoneyValue
  actual_freight?: MoneyValue
  ship_location?: string | null
  vehicle_model?: string | null
  engine_config?: string | null
  cabin_type?: string | null
}

/** 派单记录（dispatch_record；详情接口关联 carrier 带出 carrier_name） */
export interface DispatchRecord {
  id?: number
  task_id: number
  task_no?: string
  action: DispatchRecordAction
  carrier_id?: number | null
  carrier_name?: string | null
  driver_id?: number | null
  batch_no?: string | null
  dispatch_person?: string | null
  dispatch_time?: string | null
  cancel_reason?: string | null
  remark?: string | null
}

/** 状态日志（task_status_log；提车照片 URL 写 remark） */
export interface TaskStatusLog {
  id?: number
  task_id: number
  task_no?: string
  from_status?: TaskStatus | null
  from_status_name?: string | null
  to_status: TaskStatus
  /** 后端按 from_status / to_status 生成的时间轴节点名称 */
  to_status_name?: string
  source?: StatusLogSource
  operator?: string | null
  remark?: string | null
  /** 提车照片 URL 列表（后端 TEXT 存 JSON 数组字符串） */
  photos?: string | null
  create_time?: string | null
}

/** 位置回传记录（transport_track） */
export interface TransportTrack {
  id?: number
  task_id: number
  task_no?: string
  /** 狮桥运单号：SQ+yyyyMMdd+任务 id 补零 4 位 */
  transport_no?: string
  longitude: number | string
  latitude: number | string
  location_desc?: string | null
  speed?: number | string | null
  report_time?: string
  route_path?: [number, number][] | string | null
  route_distance?: number | null
  route_duration?: number | null
  route_status?: 'SUCCESS' | 'FAILED' | 'SKIPPED' | 'REJECTED' | null
  route_error?: string | null
}

/** 任务详情响应（契约 5.4 GET /api/shipping-tasks/:id） */
export interface ShippingTaskDetail {
  task: ShippingTask
  vehicles: ShippingTaskVehicle[]
  dispatchRecords: DispatchRecord[]
  statusLogs: TaskStatusLog[]
  tracks: TransportTrack[]
  esigns: EsignRecord[]
  allowedActions: TaskAllowedAction[]
}

export interface ShippingTaskQuery extends PageQuery {
  task_no?: string
  apply_no?: string
  order_no?: string
  vin?: string
  customer_name?: string
  status?: TaskStatus | '' | null
  carrier_id?: number | '' | null
  start_date?: string
  end_date?: string
  plan_pickup_start?: string
  plan_pickup_end?: string
  /** 对照预测到达：准点 / 晚点 / 超时 */
  timeliness?: 'PUNCTUAL' | 'WITHIN_GRACE' | 'OVER_GRACE' | '' | null
  task_source?: 'CRM' | 'MANUAL' | 'VDM' | '' | null
  task_type?: TaskType | '' | null
}

export interface AddressSuggestion {
  id: string | null
  name: string
  detail_address: string
  formatted_address: string
  area: string
  region_codes: [string, string, string]
  province: string
  city: string
  district: string
  adcode: string
  longitude: number
  latitude: number
}

export type TaskRouteSection = 'pickup' | 'delivery' | 'all'

export interface TaskRoutePayload {
  version: number
  section: TaskRouteSection
  pickupArea?: string
  pickupAddress?: string
  pickupContact?: string
  pickupPhone?: string
  deliveryArea?: string
  deliveryAddress?: string
  receiverName?: string
  receiverPhone?: string
}

export interface TaskRouteResult {
  task_id: number
  task_no: string
  status: 'WAIT_DISPATCH'
  version: number
  pickupArea?: string | null
  pickupAddress?: string | null
  pickupContact?: string | null
  pickupPhone?: string | null
  deliveryArea?: string | null
  deliveryAddress?: string | null
  receiverName?: string | null
  receiverPhone?: string | null
  start_longitude: number | null
  start_latitude: number | null
  end_longitude: number | null
  end_latitude: number | null
  mileage?: number | string | null
  route_mileage: number | null
  predicted_arrive_time: string | null
}

/** 派单/改派请求体 */
export interface DispatchTaskPayload {
  task_id: number
  carrier_id: number
  remark?: string
  version: number
}

/** 取消派单请求体 */
export interface CancelDispatchPayload {
  task_id: number
  reason: string
  remark?: string
  version: number
}

/** 批量派单请求体 */
export interface BatchDispatchPayload {
  task_ids: number[]
  carrier_id: number
  remark?: string
}

/** 批量派单跳过项 */
export interface BatchDispatchSkipped {
  task_id: number
  task_no: string
  reason: string
}

/** 批量派单响应（契约 5.4） */
export interface BatchDispatchResult {
  dispatched: number
  total_freight: number | string
  skipped: BatchDispatchSkipped[]
}

/**
 * 单笔派单/取消派单/改派响应：契约说明"返回狮桥同步说明文案"，
 * 字段形态由后端定，此处宽松约束，页面按 message/syncNote 展示。
 */
export interface DispatchResult {
  message?: string
  syncNote?: string
  [key: string]: unknown
}

// ---------------------------------------------------------------------------
// 在途监控
// ---------------------------------------------------------------------------

/** 最近一条位置信息（跟踪列表行内嵌） */
export interface LatestTrack {
  transport_no?: string
  location_desc?: string | null
  longitude?: number | string
  latitude?: number | string
  speed?: number | string | null
  report_time?: string
}

/** 在途任务列表行（scope=transit 仅在途；scope=history 仅已完结，契约 5.5） */
export interface TrackingTask {
  id: number
  task_no: string
  order_no?: string | null
  apply_no?: string
  customer_name?: string
  vins?: string
  vehicle_models?: string
  carrier_name?: string | null
  driver_name?: string | null
  driver_phone?: string | null
  ship_location?: string | null
  pickup_address?: string | null
  delivery_address?: string | null
  plan_freight?: MoneyValue
  /** 里程 km（CRM 发运申请下发；手工单为空） */
  mileage?: number | string | null
  /** 路线预算里程 km（起终点导航） */
  route_mileage?: number | string | null
  task_source?: string | null
  task_type?: TaskType | null
  /** 1 表示提车或交付地址在首次下发后改过，计划里程改显示导航里程 */
  endpoints_changed?: number | string | null
  status: TaskStatus
  /** 准点情况，查询时计算，不落库 */
  timeliness?: 'PUNCTUAL' | 'WITHIN_GRACE' | 'OVER_GRACE' | null
  ship_time?: string | null
  outbound_date?: string | null
  arrive_time?: string | null
  finish_time?: string | null
  create_time?: string
  latest_track?: LatestTrack | null
}

export interface TrackingQuery extends PageQuery {
  /** transit=在途监控（默认）；history=已完结历史轨迹 */
  scope?: 'transit' | 'history'
  task_no?: string
  transport_no?: string
  apply_no?: string
  customer_name?: string
  vin?: string
  carrier_id?: number
  task_type?: TaskType | '' | null
}

/** 全国态势行：列表字段 + 轨迹折线（经纬度对，已降采样） */
export interface TrackingOverviewTask extends TrackingTask {
  points: Array<[number, number]>
}

/** 全国态势响应（契约 5.5 GET /api/tracking/overview） */
export interface TrackingOverview {
  scope: 'transit' | 'history'
  tasks: TrackingOverviewTask[]
}

/** 在途任务详情响应（契约 5.5；tracks 时间升序） */
export interface TrackingTaskDetail {
  task: TrackingTask & Partial<ShippingTask>
  statusLogs: TaskStatusLog[]
  tracks: TransportTrack[]
}

// ---------------------------------------------------------------------------
// 应付运费（结算管理）
// ---------------------------------------------------------------------------

/** 运费结算单（freight_bill，到达时生成） */
export interface FreightBill extends AuditFields {
  id: number
  freight_no: string
  task_id: number
  task_no: string
  carrier_id?: number | null
  carrier_name?: string | null
  driver_id?: number | null
  driver_name?: string | null
  start_location?: string | null
  end_location?: string | null
  mileage?: number | string | null
  stp_plan_mileage?: number | string | null
  actual_mileage?: number | string | null
  carrier_reported_mileage?: number | string | null
  actual_start_address?: string | null
  actual_end_address?: string | null
  upstream_plan_freight?: MoneyValue
  stp_plan_freight?: MoneyValue
  plan_freight?: MoneyValue
  carrier_reported_freight?: MoneyValue
  actual_calc_freight?: MoneyValue
  pending_freight?: MoneyValue
  actual_freight?: MoneyValue
  exception_fee?: MoneyValue
  exception_desc?: string | null
  finish_time?: string | null
  reconcile_status: ReconcileStatus
  reconcile_time?: string | null
  reconciler?: string | null
}

/** 运费调整记录（freight_adjust_log） */
export interface FreightAdjustLog {
  id?: number
  freight_bill_id?: number
  freight_no?: string
  before_freight: number | string
  after_freight: number | string
  adjust_reason: string
  operator?: string | null
  create_time?: string
}

export interface FreightBillQuery extends PageQuery {
  freight_no?: string
  task_no?: string
  order_no?: string
  apply_no?: string
  vin?: string
  carrier_id?: number | '' | null
  task_status?: TaskStatus | '' | null
  reconcile_status?: ReconcileStatus | '' | null
  start_time?: string
  end_time?: string
}

/** 运费列表响应（含合计金额，契约 5.6） */
export interface FreightBillListResult extends PageResult<FreightBill> {
  amount?: number | string | null
}

/** 运费明细响应（契约 5.6；无修改记录则 adjustLogs 为空数组） */
export interface FreightBillDetail {
  bill: FreightBill
  adjustLogs: FreightAdjustLog[]
}

/** 修改待核运费请求体（仅待对账可改，确认对账后写入结算实际运费） */
export interface FreightAdjustPayload {
  actual_freight: number | string
  reason: string
}

// ---------------------------------------------------------------------------
// 运输异常审批
// ---------------------------------------------------------------------------

export type TransportExceptionStatus = 'PENDING' | 'APPROVED' | 'REJECTED'

export interface TransportException {
  id: number
  report_no: string
  task_id: number
  task_no: string
  order_no?: string | null
  apply_no?: string | null
  /** 任务车辆 VIN，一车一单；异常按任务维度展示，多车时逗号分隔 */
  vin?: string | null
  task_status?: TaskStatus
  carrier_name?: string | null
  exception_type: string
  delay_days: number
  reason: string
  reporter?: string | null
  report_time: string
  attachments: string[]
  status: TransportExceptionStatus
  current_predicted_arrive_time?: string | null
  before_predicted_arrive_time?: string | null
  approved_arrive_time?: string | null
  review_comment?: string | null
  reviewer_id?: number | null
  reviewer_name?: string | null
  review_time?: string | null
  version: number
  create_time?: string
  update_time?: string
  idempotent?: boolean
}

export interface TransportExceptionQuery extends PageQuery {
  task_no?: string
  apply_no?: string
  vin?: string
  carrier_id?: number | null
  exception_type?: string
  status?: TransportExceptionStatus | '' | null
  report_start?: string
  report_end?: string
}

export interface TransportExceptionReviewPayload {
  result: 'APPROVED' | 'REJECTED'
  reviewComment?: string
  version: number
}

// ---------------------------------------------------------------------------
// 电子签
// ---------------------------------------------------------------------------

/** 电子签记录（esign_record，按 VIN+applyNo 匹配任务） */
export interface EsignRecord extends AuditFields {
  id?: number
  /** 电子签 ID（CRM 同步，同一电子签可覆盖多个 VIN，与 VIN 联合唯一） */
  esign_id: string
  task_id?: number | null
  task_no?: string | null
  /** VIN（业务主键，每台车至多一条待签署（当前）电子签明细） */
  vin: string
  apply_no: string
  sign_type?: string | null
  trigger_node?: string | null
  sign_party?: string | null
  initiate_time?: string | null
  sign_status: EsignStatus
  sign_time?: string | null
}

export interface EsignQuery extends PageQuery {
  esign_id?: string
  task_no?: string
  vin?: string
  order_no?: string
  apply_no?: string
  sign_status?: EsignStatus | '' | null
  /** 关联运单状态，对应 shipping_task.status */
  task_status?: TaskStatus | '' | null
  /** 签署类型筛选：logistics 物流交接单，customer 客户交接单 */
  handover?: 'logistics' | 'customer' | '' | null
  /** 签署人列：委托方，当前展示值为深向 */
  consignor?: string
  /** 签署人列：承运商，读电子签记录上的名称 */
  carrier?: string
  /** 签署人列：客户。物流交接单该列为空 */
  signer_customer?: string
  /** 1 时按电子签记录返回，不按 VIN 合并（详情用） */
  ungrouped?: 1 | 0 | boolean
}

// ---------------------------------------------------------------------------
// 工作台统计
// ---------------------------------------------------------------------------

/**
 * GET /api/stats 工作台统计（契约 5.1：结构自定，前端适配）。
 * 除下列约定字段外允许附加字段（值为 unknown，页面按需断言）。
 */
export interface DashboardStats {
  /** 各状态任务数 */
  taskStatusCount?: Partial<Record<TaskStatus, number>>
  /** 今日新增任务数 */
  todayNewCount?: number
  /** 待对账笔数 */
  pendingReconcileCount?: number
  /** 待对账金额合计 */
  pendingReconcileAmount?: MoneyValue
  /** 在途任务数 */
  inTransitCount?: number
  /** 电子签待签署数 */
  waitSignEsignCount?: number
  [key: string]: unknown
}

// ---------------------------------------------------------------------------
// 外部接口（/api/external，camelCase，均幂等，契约第 6 节）
// ---------------------------------------------------------------------------

/** #1 CRM 下发车辆明细 */
export interface ReceiveVehiclePayload {
  vin: string
  orderNo?: string
  reportNo?: string
  planFreight?: number | string
  shipLocation?: string
  vehicleModel?: string
  engineConfig?: string
  cabinType?: string
}

/** #1 CRM 下发发运申请 */
export interface ReceiveTaskPayload {
  applyNo: string
  customerName: string
  vehicles: ReceiveVehiclePayload[]
  region?: string
  salesPerson?: string
  salesPhone?: string
  deliveryArea?: string
  deliveryAddress: string
  receiverName?: string
  receiverPhone?: string
  factory?: string
  storageLocation?: string
  shipMethod?: string
  customerExpectedPickupTime?: string
  /** 旧版兼容字段：按客户预计提车时间保存 */
  planPickupDate?: string
  remark?: string
}

/** #2 CRM 同步物流电子签发起（一签多 VIN：vinList 优先，兼容单值 vin，二选一） */
export interface EsignSyncPayload {
  esignId: string
  /** 单 VIN（兼容旧调用） */
  vin?: string
  /** 一签多 VIN：每个 VIN 拆一行明细 */
  vinList?: string[]
  applyNo: string
  orderNo?: string
  signType?: string
  triggerNode?: string
  signParty?: string
}

/** #3 CRM 取消前查询响应 */
export interface CancelCheckResult {
  taskNo: string
  status: TaskStatus
  cancellable: boolean
  message: string
}

/** #4 狮桥电子签回执确认响应 */
export interface EsignReceiptResult {
  esignId: string
  signStatus: EsignStatus
}

/** #6 CRM 取消请求 */
export interface ExternalCancelPayload {
  orderNo?: string
  applyNo?: string
  taskNo?: string
  cancelReason?: string
}

/** #8 WMS 出库状态回传 */
export interface WmsOutboundPayload {
  orderNo?: string
  applyNo?: string
  taskNo?: string
  outboundTime?: string
}

/** #10 狮桥司机同步 */
export interface ExternalDriverSyncPayload {
  driverName: string
  phone: string
  idCard: string
  licenseNo?: string
  licenseType?: string
  licenseValidFrom?: string
  licenseValidTo?: string
  carrierId?: number | string
}

/** #12 承运商接单（分配司机；待接单且任务还没有计划提车日期时必须带 planPickupDate） */
export interface ExternalAcceptPayload extends ExternalTaskRef {
  driverId: number | string
  planPickupDate?: string
}

/** #12 司机确认提车（=发运，含提车照片） */
export interface ExternalPickupPayload extends ExternalTaskRef {
  /** 实际提车时间（YYYY-MM-DD HH:mm:ss，即发运时间，不得晚于当前时间） */
  actualPickupDate?: string
  /** 提车照片 URL 列表 */
  photos?: string[]
}

/** #12 司机到达（回填实际运费/里程/到达时间） */
export interface ExternalArrivePayload extends ExternalTaskRef {
  /** 实际运费 */
  actualFreight?: number | string
  /** 里程 */
  mileage?: number | string
  /** 到达时间（YYYY-MM-DD HH:mm:ss，不传取当前时间，不得晚于当前时间） */
  arriveTime?: string
  /** 逐车实际运费（一车一单，仅 1 台，兼容保留） */
  vehicles?: Array<{ vin: string; actualFreight: number | string }>
}

/** #12 司机完结 */
export type ExternalFinishPayload = ExternalTaskRef

/** #14 CRM 电子签签署状态同步 */
export interface EsignSignStatusPayload {
  esignId: string
  /** CRM 原文签署状态（未签署 / 深向-客户-待客户签署 / 深向-物流-待物流签署 / 深向-物流-完成签署 / 深向-物流-客户-待客户签署 / 深向-物流-客户-待物流签署 / 已完成签署）；仅「已完成签署」回填签署时间 */
  signStatus: string
}
