import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'load-timeline:entries'
// 数据版本号：每次落盘递增。批处理用它判断批开始后是否有人动过数据。
const REVISION_KEY = 'load-timeline:revision'
// 最近一次批处理回执，按模块保存；刷新后仍能查到原回执。
const RECEIPT_KEY = 'load-timeline:batch-receipts'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function hasStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

function readRevision(): number {
  if (!hasStorage()) return 0
  const raw = window.localStorage.getItem(REVISION_KEY)
  const value = raw === null ? 0 : Number(raw)
  return Number.isFinite(value) ? value : 0
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (!hasStorage()) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return { ...fallback, ...parsed }
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

let cache: Record<string, EntryRow[]> | null = null
let knownRevision = -1

// 其他标签页落盘后会改版本号。这里检测到版本变化就丢掉内存缓存，
// 保证本页读到的是最新数据，而不是另一份旧快照。
function ensureFresh(): void {
  if (!hasStorage()) return
  const revision = readRevision()
  if (revision !== knownRevision) {
    knownRevision = revision
    cache = null
  }
}

export function allRows(): Record<string, EntryRow[]> {
  ensureFresh()
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

// 重新读一次 localStorage。只有版本号变化（别的标签页写过）时才真正解析；
// 批处理每个分片调用它，避免用旧快照覆盖另一个标签页刚写入的改动。
export function readRowsFresh(key: string): EntryRow[] {
  ensureFresh()
  if (cache === null) {
    cache = readStorage()
  }
  return cache[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): number {
  ensureFresh()
  const next = { ...(cache ?? readStorage()), [key]: rows }
  cache = next
  let revision = readRevision() + 1
  knownRevision = revision
  if (hasStorage()) {
    // 只写一次：批量操作在分片边界调用，避免逐条序列化整个数据集。
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    window.localStorage.setItem(REVISION_KEY, String(revision))
  }
  return revision
}

// 仅当数据版本仍是批处理读到的版本时才落盘。
// 否则说明别的标签页刚写过，返回 null，由调用方退回重算，避免覆盖对方改动。
export function saveRowsIfUnchanged(
  key: string,
  rows: EntryRow[],
  expectedRevision: number,
): number | null {
  ensureFresh()
  if (currentRevision() !== expectedRevision) return null
  return saveRows(key, rows)
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}

export function currentRevision(): number {
  ensureFresh()
  return knownRevision < 0 ? 0 : knownRevision
}

// 页面挂载时监听其他标签页的写入；回调里由视图决定是否重新拉列表。
export function onExternalChange(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const handler = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY || event.key === REVISION_KEY) {
      cache = null
      knownRevision = readRevision()
      callback()
    }
  }
  window.addEventListener('storage', handler)
  return () => window.removeEventListener('storage', handler)
}

export type StoredReceipts = Record<string, unknown>

export function readReceipts(): StoredReceipts {
  if (!hasStorage()) return {}
  const raw = window.localStorage.getItem(RECEIPT_KEY)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as StoredReceipts) : {}
  } catch {
    return {}
  }
}

type TerminalReceipt = { batchId?: string; status?: string }

// 正在运行的分片回执不应覆盖同一批已经结束/取消的终态回执。
function wouldRegress(stored: unknown, incoming: unknown): boolean {
  const prev = stored as TerminalReceipt | undefined
  const next = incoming as TerminalReceipt | undefined
  return Boolean(
    prev && next &&
    prev.batchId && prev.batchId === next.batchId &&
    prev.status !== 'running' && next.status === 'running',
  )
}

export function writeReceipt(key: string, receipt: unknown): void {
  if (!hasStorage()) return
  const receipts = readReceipts()
  if (wouldRegress(receipts[key], receipt)) return
  receipts[key] = receipt
  window.localStorage.setItem(RECEIPT_KEY, JSON.stringify(receipts))
}

// 回执可能被本页和其他标签页同时更新，读-改-写会丢数据。
// 跨标签页用 Web Locks 串行化；不支持时退回本页队列。
let receiptQueue: Promise<void> = Promise.resolve()

export function updateReceipt(key: string, receipt: unknown): Promise<void> {
  if (!hasStorage()) return Promise.resolve()
  const write = () => {
    const receipts = readReceipts()
    if (wouldRegress(receipts[key], receipt)) return
    receipts[key] = receipt
    window.localStorage.setItem(RECEIPT_KEY, JSON.stringify(receipts))
  }
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined
  if (locks && typeof locks.request === 'function') {
    return locks.request('load-timeline-receipts', write).then(() => {})
  }
  receiptQueue = receiptQueue.then(write, write)
  return receiptQueue
}
