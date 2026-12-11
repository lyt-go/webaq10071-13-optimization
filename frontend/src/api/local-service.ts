import { MODULE_BY_KEY } from '@/data/modules'
import {
  allRows,
  currentRevision,
  listRows,
  readReceipts,
  readRowsFresh,
  resetRows,
  saveRows,
  saveRowsIfUnchanged,
  updateReceipt,
} from '@/data/local-store'
import type {
  ActionResult,
  BatchAcceptedEntry,
  BatchReceipt,
  BatchRejectedEntry,
  BatchRunHandle,
  EntryRow,
  ModuleMeta,
  OverviewResult,
  PageResult,
  ReceiptVerdict,
} from '@/data/types'
import { domainFor } from '@/domain'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `校验未通过：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

type ActionEvaluation =
  | { ok: true; row: EntryRow }
  | { ok: false; reason: string }

// 只做规则判断，不落盘。单条操作和批量分片共用同一套规则，
// 保证「批量提交」与逐条点击的受理口径一致。
function evaluateAction(
  meta: ModuleMeta,
  rows: EntryRow[],
  row: EntryRow,
  action: string,
): ActionEvaluation {
  const target = domainFor(meta.key).actionTarget(action)
  if (!target) {
    return { ok: false, reason: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = row[hold.match_field]
    const sourceRows = hold.source === meta.key ? rows : readRowsFresh(hold.source)
    if (!link || sourceRows.some((source) => source[hold.match_field] === link && source.status === hold.source_status)) {
      return { ok: false, reason: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  return {
    ok: true,
    row: {
      ...row,
      status: target,
      pending: target !== lastStatus && target !== '已确认',
      abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
    },
  }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const evaluation = evaluateAction(meta, rows, rows[index], action)
  if (!evaluation.ok) {
    return { ok: false, message: evaluation.reason }
  }
  const next = [...rows]
  next[index] = evaluation.row
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

// ========== 跨模块操作 ==========

export interface CrossModuleReport {
  generatedAt: string
  totalModules: number
  totalEntries: number
  moduleSummaries: {
    key: string
    name: string
    total: number
    pending: number
    confirmed: number
    abnormal: number
  }[]
}

export function generateCrossModuleReport(): CrossModuleReport {
  const data = allRows()
  const summaries = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = data[meta.key] ?? []
    return {
      key: meta.key,
      name: meta.name,
      total: entries.length,
      pending: entries.filter((r) => r.pending).length,
      confirmed: entries.filter((r) => r.status === '已确认').length,
      abnormal: entries.filter((r) => r.abnormal).length,
    }
  })
  return {
    generatedAt: new Date().toISOString(),
    totalModules: summaries.length,
    totalEntries: summaries.reduce((s, m) => s + m.total, 0),
    moduleSummaries: summaries,
  }
}

export function downloadCrossModuleReport(): void {
  const report = generateCrossModuleReport()
  const json = JSON.stringify(report, null, 2)
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `cross-module-report-${Date.now()}.json`
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

// ========== JSON 批量导出 ==========

export interface FullExportData {
  exportVersion: number
  exportedAt: string
  repo: string
  modules: Record<string, EntryRow[]>
  meta: { key: string; name: string; entity: string }[]
}

export function exportAllJson(): FullExportData {
  const data = allRows()
  return {
    exportVersion: 1,
    exportedAt: new Date().toISOString(),
    repo: 'load-timeline',
    modules: data,
    meta: [...MODULE_BY_KEY.values()].map((m) => ({ key: m.key, name: m.name, entity: m.entity })),
  }
}

export function downloadAllJson(): void {
  const exportData = exportAllJson()
  const json = JSON.stringify(exportData, null, 2)
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `full-export-load-timeline-${Date.now()}.json`
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

// ========== 数据导入与校验 ==========

export interface ImportResult {
  ok: boolean
  importedModules: number
  importedEntries: number
  skippedEntries: number
  errors: string[]
}

function validateImportModule(key: string, rows: unknown[]): string[] {
  const errors: string[] = []
  if (!MODULE_BY_KEY.has(key)) {
    errors.push(`模块 ${key} 未在系统中登记`)
    return errors
  }
  if (!Array.isArray(rows)) {
    errors.push(`模块 ${key} 的数据格式无效，需要数组`)
    return errors
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as Record<string, unknown>
    if (!row || typeof row !== 'object') {
      errors.push(`模块 ${key} 第${i + 1}条数据格式无效`)
      continue
    }
    if (typeof row.id !== 'number') {
      errors.push(`模块 ${key} 第${i + 1}条缺少有效id`)
    }
  }
  return errors
}

function sanitizeRow(row: Record<string, unknown>): EntryRow {
  return {
    id: typeof row.id === 'number' ? row.id : 0,
    status: typeof row.status === 'string' ? row.status : '草稿',
    pending: typeof row.pending === 'boolean' ? row.pending : true,
    abnormal: typeof row.abnormal === 'boolean' ? row.abnormal : false,
    ...row,
  }
}

export function importFromJson(jsonStr: string): ImportResult {
  const result: ImportResult = {
    ok: false,
    importedModules: 0,
    importedEntries: 0,
    skippedEntries: 0,
    errors: [],
  }
  try {
    const parsed = JSON.parse(jsonStr)
    if (!parsed || typeof parsed !== 'object') {
      result.errors.push('JSON数据格式无效')
      return result
    }
    const modules = (parsed.modules ?? parsed) as Record<string, unknown>
    const existingData = allRows()

    for (const [key, rows] of Object.entries(modules)) {
      const validationErrors = validateImportModule(key, rows as unknown[])
      if (validationErrors.length > 0) {
        result.errors.push(...validationErrors)
        result.skippedEntries += Array.isArray(rows) ? (rows as unknown[]).length : 0
        continue
      }
      const existing = existingData[key] ?? []
      const sanitizedRows = (rows as Record<string, unknown>[]).map(sanitizeRow)
      const existingIds = new Set(existing.map((r) => r.id))
      const newRows = sanitizedRows.filter((r) => !existingIds.has(r.id))
      saveRows(key, [...existing, ...newRows])
      result.importedModules++
      result.importedEntries += newRows.length
    }
    result.ok = result.errors.length === 0
  } catch (err) {
    result.errors.push(`JSON解析异常: ${err instanceof Error ? err.message : String(err)}`)
  }
  return result
}

// ========== 批量操作 ==========

// 兼容旧调用：同步整批处理，只在结束时落盘一次。
// 界面上的「批量提交确认」走 startBatchRun，它分片执行并可随时取消。
export function batchRunAction(key: string, action: string): { success: number; failed: number; message: string } {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { success: 0, failed: 0, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = readRowsFresh(key)
  const next = [...rows]
  let success = 0
  let failed = 0
  for (let index = 0; index < next.length; index++) {
    const evaluation = evaluateAction(meta, next, next[index], action)
    if (evaluation.ok) {
      next[index] = evaluation.row
      success++
    } else {
      failed++
    }
  }
  if (success > 0) saveRows(key, next)
  return {
    success,
    failed,
    message: `批量${action}: 成功${success}条, 失败${failed}条`,
  }
}

export function batchConfirmAll(): { results: { key: string; name: string; confirmed: number; failed: number }[] } {
  const results: { key: string; name: string; confirmed: number; failed: number }[] = []
  for (const meta of MODULE_BY_KEY.values()) {
    const batch = batchRunAction(meta.key, '提交确认')
    results.push({
      key: meta.key,
      name: meta.name,
      confirmed: batch.success,
      failed: batch.failed,
    })
  }
  return { results }
}

export function batchResetAll(): void {
  for (const meta of MODULE_BY_KEY.values()) {
    resetRows(meta.key)
  }
}

// ========== 分片批量提交（可取消、带版本回执） ==========

export interface BatchRunOptions {
  /** 每个分片最多处理的记录数，默认 8。 */
  chunkSize?: number
  /** 单个分片最长处理时间，默认 6ms。 */
  sliceBudgetMs?: number
  onProgress?: (receipt: BatchReceipt) => void
  /** 本分片刚受理并落盘的记录，视图可就地更新对应行，避免整表重绘。 */
  onAccepted?: (rows: EntryRow[]) => void
}

// 让出主线程：优先等下一帧，页面不可见时用 48ms 定时器兜底，
// 两种情况都远小于 100ms，保证批量过程中输入始终能及时处理。
function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') {
      setTimeout(resolve, 0)
      return
    }
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, 48)
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(finish)
    } else {
      setTimeout(finish, 0)
    }
  })
}

function newBatchId(): string {
  return `B${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export function startBatchRun(
  key: string,
  action: string,
  options: BatchRunOptions = {},
): BatchRunHandle {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    throw new Error(`${meta.entity}没有登记「${action}」这个动作`)
  }
  const chunkSize = Math.max(1, options.chunkSize ?? 8)
  const sliceBudgetMs = Math.max(1, options.sliceBudgetMs ?? 6)

  // 批开始时的候选范围和状态快照：后续回执、核对都以这份为准。
  const startRows = readRowsFresh(key)
  const snapshot = startRows.map((row) => ({ id: Number(row.id), status: String(row.status) }))
  const startRevision = currentRevision()

  const receipt: BatchReceipt = {
    batchId: newBatchId(),
    moduleKey: key,
    moduleName: meta.name,
    action,
    targetStatus: target,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    heartbeatAt: new Date().toISOString(),
    status: 'running',
    startRevision,
    endRevision: null,
    externalChange: false,
    totalCandidates: snapshot.length,
    processed: 0,
    snapshot,
    accepted: [],
    rejected: [],
  }
  // 批开始时先落一份空回执，另一个标签页立刻就能看到本批已开始。
  updateReceipt(key, receipt) as Promise<unknown>

  let cursor = 0
  let frozen = false
  let expectedRevision = startRevision
  let persistCountdown = 0
  let resolvePromise: (value: BatchReceipt) => void = () => {}
  const promise = new Promise<BatchReceipt>((resolve) => {
    resolvePromise = resolve
  })

  function publish() {
    options.onProgress?.(receipt)
  }

  function persist() {
    void updateReceipt(key, receipt)
  }

  function finalize(status: BatchReceipt['status']) {
    if (frozen) return
    frozen = true
    receipt.status = status
    receipt.finishedAt = new Date().toISOString()
    receipt.endRevision = currentRevision()
    // 结束/取消时写一份完整回执；之后任何迟来的分片都不会再改它。
    persist()
    publish()
    resolvePromise(receipt)
  }

  function runSlice() {
    if (frozen) return

    let revisionAtRead = currentRevision()
    if (revisionAtRead !== expectedRevision) {
      // 批开始后别的标签页或本页其他操作写过数据，标记回执。
      receipt.externalChange = true
    }
    let workingRows = readRowsFresh(key)
    revisionAtRead = currentRevision()

    const positionById = new Map<number, number>()
    workingRows.forEach((row, index) => positionById.set(Number(row.id), index))

    const nextRows = [...workingRows]
    const acceptedThisSlice: EntryRow[] = []
    const acceptedBefore = receipt.accepted.length
    const rejectedBefore = receipt.rejected.length
    const cursorBefore = cursor
    let changed = false
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()

    while (cursor < snapshot.length) {
      if (frozen) break
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
      if (cursor > cursorBefore && (cursor >= cursorBefore + chunkSize || elapsed > sliceBudgetMs)) {
        break
      }
      const snap = snapshot[cursor]
      const position = positionById.get(snap.id)
      if (position === undefined) {
        receipt.rejected.push({ id: snap.id, reason: '记录已不存在' })
        cursor++
        continue
      }
      const current = nextRows[position]
      if (String(current.status) !== snap.status) {
        // 批开始后这一条被改过，不覆盖它；回执里写明未受理原因。
        receipt.rejected.push({
          id: snap.id,
          reason: `状态已变更（批开始时「${snap.status}」，当前「${String(current.status)}」）`,
        })
        cursor++
        continue
      }
      const evaluation = evaluateAction(meta, nextRows, current, action)
      if (!evaluation.ok) {
        receipt.rejected.push({ id: snap.id, reason: evaluation.reason })
        cursor++
        continue
      }
      nextRows[position] = evaluation.row
      acceptedThisSlice.push(evaluation.row)
      receipt.accepted.push({
        id: snap.id,
        status: String(evaluation.row.status),
        pending: Boolean(evaluation.row.pending),
        acceptedAt: new Date().toISOString(),
        row: evaluation.row,
      })
      changed = true
      cursor++
    }

    // 若分片计算期间又有别的写入落盘，丢弃本片结果、退回游标重试，
    // 避免用旧快照覆盖别人刚写的数据，也避免受理范围悄悄多算。
    if (currentRevision() !== revisionAtRead) {
      receipt.externalChange = true
      receipt.accepted.length = acceptedBefore
      receipt.rejected.length = rejectedBefore
      cursor = cursorBefore
      receipt.processed = cursor
      publish()
      schedule()
      return
    }

    if (changed) {
      const committed = saveRowsIfUnchanged(key, nextRows, revisionAtRead)
      if (committed === null) {
        // 分片计算期间别的标签页刚写盘：本片作废，退回游标重算。
        receipt.externalChange = true
        receipt.accepted.length = acceptedBefore
        receipt.rejected.length = rejectedBefore
        cursor = cursorBefore
        receipt.processed = cursor
        publish()
        schedule()
        return
      }
      expectedRevision = committed
    }
    receipt.processed = cursor
    receipt.heartbeatAt = new Date().toISOString()

    if (acceptedThisSlice.length) {
      options.onAccepted?.(acceptedThisSlice)
    }
    // 运行中按分片节流持久化，取消/结束时再写一次完整回执。
    if (++persistCountdown >= 8) {
      persistCountdown = 0
      persist()
    }
    publish()

    if (cursor >= snapshot.length) {
      finalize('completed')
      return
    }
    schedule()
  }

  function schedule() {
    void yieldToMain().then(() => {
      if (!frozen) runSlice()
    })
  }

  publish()
  schedule()

  return {
    receipt,
    promise,
    cancel: () => finalize('cancelled'),
  }
}

export function getStoredReceipt(key: string): BatchReceipt | null {
  const stored = readReceipts()[key] as BatchReceipt | undefined
  if (!stored || typeof stored !== 'object' || !Array.isArray(stored.accepted) || !Array.isArray(stored.snapshot)) {
    return null
  }
  // 批处理随页面存在；超过一段时间没有心跳，说明原页面已关闭/刷新，
  // 视为在最后已受理处中断，回执照旧可按「已取消」口径核对。
  if (stored.status === 'running') {
    const beat = Date.parse(stored.heartbeatAt ?? stored.startedAt)
    if (Number.isFinite(beat) && Date.now() - beat > 15000) {
      return {
        ...stored,
        status: 'cancelled',
        interrupted: true,
        finishedAt: stored.finishedAt ?? new Date(beat).toISOString(),
        endRevision: stored.endRevision ?? null,
      }
    }
  }
  return stored
}

/** 回执核对：该编号是否在原批受理、受理时状态、当前列表状态是否已变化。 */
export function inspectReceipt(receipt: BatchReceipt | null, key: string, id: number): ReceiptVerdict | null {
  if (!receipt) return null
  const snapshotStatus = receipt.snapshot.find((row) => row.id === id)?.status ?? null
  const accepted = receipt.accepted.find((row) => row.id === id) ?? null
  const rejected = receipt.rejected.find((row) => row.id === id) ?? null
  const liveRow = listRows(key).find((row) => Number(row.id) === id)
  const liveStatus = liveRow ? String(liveRow.status) : null
  const inSnapshot = snapshotStatus !== null
  const authorityStatus = accepted ? accepted.status : snapshotStatus
  const liveDiffers = liveStatus !== authorityStatus

  let reason: string
  if (accepted) {
    reason = `编号 ${id} 在原批已受理（受理时状态「${accepted.status}」）`
  } else if (rejected) {
    reason = `编号 ${id} 未在原批受理（${rejected.reason}）`
  } else if (inSnapshot) {
    reason = receipt.status === 'cancelled'
      ? `编号 ${id} 在取消时尚未处理，未在原批受理`
      : `编号 ${id} 尚未处理，未在原批受理`
  } else {
    reason = `编号 ${id} 不在本批候选范围内`
  }
  if (liveDiffers) {
    reason += `；当前列表状态「${liveStatus ?? '不存在'}」，与回执版本不同`
  }

  return {
    id,
    inSnapshot,
    acceptedInBatch: Boolean(accepted),
    acceptanceStatus: accepted?.status ?? null,
    snapshotStatus,
    liveStatus,
    liveDiffers,
    reason,
  }
}

/** 下载回执受理范围：状态取自回执冻结值，不读当前列表。 */
export function downloadBatchReceipt(receipt: BatchReceipt | null): void {
  if (!receipt) return
  const meta = moduleMeta(receipt.moduleKey)
  const header = ['批次', '编号', '状态', '待处理', '受理时刻', ...meta.fields]
  const lines = [header.map(csvCell).join(',')]
  const accepted = [...receipt.accepted].sort((a, b) => a.id - b.id)
  for (const entry of accepted) {
    lines.push([
      receipt.batchId,
      entry.id,
      entry.status,
      entry.pending ? '是' : '否',
      entry.acceptedAt,
      ...meta.fields.map((field) => entry.row[field] ?? ''),
    ].map(csvCell).join(','))
  }
  const blob = new Blob([`﻿${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `batch-receipt-${meta.key}-${receipt.batchId}.csv`
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function downloadStoredBatchReceipt(key: string): void {
  downloadBatchReceipt(getStoredReceipt(key))
}

// ========== 增强导出 ==========

export function downloadCrossModuleCsv(): void {
  const data = allRows()
  const header = ['模块', 'ID', '状态', '待处理', '异常']
  const lines = [header.map(csvCell).join(',')]
  for (const [key, rows] of Object.entries(data)) {
    const meta = MODULE_BY_KEY.get(key)
    const name = meta?.name ?? key
    for (const row of rows) {
      lines.push([
        name,
        row.id,
        String(row.status),
        row.pending ? '是' : '否',
        row.abnormal ? '是' : '否',
      ].map(csvCell).join(','))
    }
  }
  const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `all-modules-summary-${Date.now()}.csv`
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

// ========== 跨模块统计 ==========

export interface PageLoadAggregation {
  pagePath: string
  timelineCount: number
  dnsCount: number
  tcpCount: number
  sslCount: number
  ttfbAvg: number
  fcpAvg: number
  lcpAvg: number
  ttiAvg: number
}

export function aggregateByPagePath(): PageLoadAggregation[] {
  const data = allRows()
  const map = new Map<string, {
    timelineCount: number; dnsCount: number; tcpCount: number; sslCount: number
    ttfbSum: number; ttfbCount: number; fcpSum: number; fcpCount: number
    lcpSum: number; lcpCount: number; ttiSum: number; ttiCount: number
  }>()

  const getOrCreate = (key: string) => {
    if (!map.has(key)) {
      map.set(key, {
        timelineCount: 0, dnsCount: 0, tcpCount: 0, sslCount: 0,
        ttfbSum: 0, ttfbCount: 0, fcpSum: 0, fcpCount: 0,
        lcpSum: 0, lcpCount: 0, ttiSum: 0, ttiCount: 0,
      })
    }
    return map.get(key)!
  }

  for (const row of data.timeline ?? []) {
    const path = String(row['页面路径'] ?? '未知')
    getOrCreate(path).timelineCount++
  }
  for (const row of data.ttfb ?? []) {
    const path = String(row['请求URL'] ?? '').split('/').slice(0, 3).join('/') || '未知'
    const bucket = getOrCreate(path)
    bucket.ttfbSum += Number(row['TTFB毫秒']) || 0
    bucket.ttfbCount++
  }
  for (const row of data.fcp ?? []) {
    const path = String(row['绘制元素'] ?? '').split('/').slice(0, 3).join('/') || '未知'
    const bucket = getOrCreate(path)
    bucket.fcpSum += Number(row['绘制时刻']) || 0
    bucket.fcpCount++
  }
  for (const row of data.lcp ?? []) {
    const path = String(row['元素标签'] ?? '').split('/').slice(0, 3).join('/') || '未知'
    const bucket = getOrCreate(path)
    bucket.lcpSum += Number(row['呈现时刻']) || 0
    bucket.lcpCount++
  }
  for (const row of data.tti ?? []) {
    const path = String(row['就绪时刻'] ?? '').split('/').slice(0, 3).join('/') || '未知'
    const bucket = getOrCreate(path)
    bucket.ttiSum += Number(row['就绪时刻']) || 0
    bucket.ttiCount++
  }

  return Array.from(map.entries())
    .map(([path, d]) => ({
      pagePath: path,
      timelineCount: d.timelineCount,
      dnsCount: d.dnsCount,
      tcpCount: d.tcpCount,
      sslCount: d.sslCount,
      ttfbAvg: d.ttfbCount > 0 ? Math.round(d.ttfbSum / d.ttfbCount) : 0,
      fcpAvg: d.fcpCount > 0 ? Math.round(d.fcpSum / d.fcpCount) : 0,
      lcpAvg: d.lcpCount > 0 ? Math.round(d.lcpSum / d.lcpCount) : 0,
      ttiAvg: d.ttiCount > 0 ? Math.round(d.ttiSum / d.ttiCount) : 0,
    }))
    .sort((a, b) => b.timelineCount - a.timelineCount)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}