/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
}

/** 批量提交时的单条受理记录：只记录本批真正落盘的范围。 */
export type BatchAcceptedEntry = {
  id: number
  status: string
  pending: boolean
  acceptedAt: string
  /** 受理时刻的整行快照，下载回执用它保证与回执一致。 */
  row: EntryRow
}

export type BatchRejectedEntry = {
  id: number
  reason: string
}

export type BatchSnapshotEntry = {
  id: number
  status: string
}

/**
 * 批量提交回执。快照、受理集合与版本号在取消/结束时冻结，
 * 之后其他标签页的改动不会修改这份回执。
 */
export type BatchReceipt = {
  batchId: string
  moduleKey: string
  moduleName: string
  action: string
  targetStatus: string
  startedAt: string
  finishedAt: string | null
  /** 最近一次分片进度时间，用于识别被关闭页面中断的批。 */
  heartbeatAt: string
  status: 'running' | 'completed' | 'cancelled'
  /** 运行回执因页面关闭/刷新中断，按取消口径冻结时的标记。 */
  interrupted?: boolean
  startRevision: number
  endRevision: number | null
  externalChange: boolean
  totalCandidates: number
  processed: number
  snapshot: BatchSnapshotEntry[]
  accepted: BatchAcceptedEntry[]
  rejected: BatchRejectedEntry[]
}

export type BatchRunHandle = {
  receipt: BatchReceipt
  promise: Promise<BatchReceipt>
  cancel: () => void
}

export type ReceiptVerdict = {
  id: number
  inSnapshot: boolean
  acceptedInBatch: boolean
  acceptanceStatus: string | null
  snapshotStatus: string | null
  liveStatus: string | null
  liveDiffers: boolean
  reason: string
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}
