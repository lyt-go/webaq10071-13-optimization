<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
        <button
          class="btn"
          data-testid="batch-confirm"
          type="button"
          :disabled="batchRunning"
          @click="batchConfirm"
        >
          批量提交确认
        </button>
        <button
          v-if="batchRunning"
          class="btn ghost"
          data-testid="batch-cancel"
          type="button"
          @click="cancelBatch"
        >
          取消
        </button>
        <button class="btn" type="button" @click="resetCurrentModule">
          重置本模块
        </button>
      </div>
    </header>

    <section v-if="batch" class="batch-panel" data-testid="batch-panel">
      <div class="batch-head">
        <strong data-testid="batch-status">{{ batchHeadline }}</strong>
        <span v-if="receiptStale" class="batch-rank" data-testid="batch-rank">
          回执版本 v{{ batch.endRevision ?? batch.startRevision }} / 列表版本 v{{ liveRevision }}
        </span>
        <span data-testid="batch-progress">
          已处理 {{ batch.processed }}/{{ batch.totalCandidates }} · 受理 {{ batch.accepted.length }} 条
        </span>
        <div class="batch-actions">
          <button
            class="btn"
            data-testid="batch-download"
            type="button"
            :disabled="batchRunning || !batch.accepted.length"
            @click="downloadReceipt"
          >
            下载回执受理范围
          </button>
          <button class="btn ghost" type="button" data-testid="batch-dismiss" @click="dismissBatch">
            收起回执
          </button>
        </div>
      </div>
      <div class="batch-meter" data-testid="batch-meter" aria-hidden="true">
        <span :style="{ width: `${batchPercent}%` }"></span>
      </div>
      <p v-if="batchRunning" class="batch-note">可继续在工作台操作；点「取消」只终止尚未确认的范围。</p>
      <form class="batch-lookup" @submit.prevent="lookupId">
        <label class="filter-item">
          <span>核对编号是否在原批受理</span>
          <input v-model="lookupNumber" data-testid="batch-lookup" inputmode="numeric" placeholder="输入编号，如 203" />
        </label>
        <button class="btn" data-testid="batch-lookup-submit" type="submit">核对回执</button>
      </form>
      <p
        v-if="lookupResult"
        class="batch-verdict"
        :class="lookupResult.acceptedInBatch ? 'accepted' : 'not-accepted'"
        data-testid="batch-verdict"
      >{{ lookupResult.reason }}</p>
      <ul v-if="batch.rejected.length" class="batch-rejects">
        <li v-for="item in batch.rejected.slice(0, 5)" :key="item.id">
          编号 {{ item.id }} 未受理：{{ item.reason }}
        </li>
        <li v-if="batch.rejected.length > 5">…另有 {{ batch.rejected.length - 5 }} 条未受理</li>
      </ul>
      <details v-if="!batchRunning && pendingCandidates.length" class="batch-left">
        <summary>
          未受理 {{ pendingCandidates.length }} 条
          （<template v-for="(item, index) in batchStatusCounts" :key="item.status">
            {{ index ? '、' : '' }}{{ item.status }} {{ item.count }}
          </template>）
          — 这些记录保留原状态和操作资格
        </summary>
        <p class="batch-left-ids">
          {{ pendingCandidates.slice(0, 20).map((item) => item.id).join('、') }}<template v-if="pendingCandidates.length > 20">…</template>
        </p>
      </details>
      <p v-if="batch.externalChange" class="batch-note" data-testid="batch-external">
        批处理期间检测到其他标签页改动了数据：回执按批开始时的状态冻结，未受理的记录保持原样。
      </p>
    </section>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
      <article v-if="domainStats" class="stat-card">
        <span class="stat-label">性能等级</span>
        <strong class="stat-value" :class="perfClass">{{ perfLabel }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <div v-if="domainStatsText" class="tr-summary" style="padding: 12px 16px; border-radius: 8px; margin-bottom: 12px;">
      <p style="margin: 0; font-size: 13px;">{{ domainStatsText }}</p>
    </div>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import {
  createEntry,
  downloadBatchReceipt,
  downloadEntries,
  getStoredReceipt,
  inspectReceipt,
  listEntries,
  moduleMeta,
  runAction as applyAction,
  startBatchRun,
  resetModule,
  type BatchRunOptions,
} from '@/api/local-service'
import { currentRevision, onExternalChange } from '@/data/local-store'
import type { BatchReceipt, BatchRunHandle, EntryRow, ReceiptVerdict } from '@/data/types'
import { domainFor } from '@/domain'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})

const storedBatch = getStoredReceipt(meta.key)
// 挂载时若回执仍是运行中，说明发起它的页面已刷新/关闭/离开：
// 本页没有可取消的批，按「中断」口径冻结核对，避免误以为还在跑。
const batch = ref<BatchReceipt | null>(
  storedBatch && storedBatch.status === 'running'
    ? { ...storedBatch, status: 'cancelled', interrupted: true }
    : storedBatch,
)
// 只有本页真正发起的批才算「运行中」；刷新页后遗留的运行回执按中断口径核对。
const batchRunning = ref(false)
const lookupNumber = ref('')
const lookupResult = ref<ReceiptVerdict | null>(null)
const liveRevision = ref(currentRevision())
let activeBatch: BatchRunHandle | null = null
let externalReloadTimer: ReturnType<typeof setTimeout> | null = null

// 回执冻结后若列表版本继续前进，说明回执和当前列表不是同一版本。
const receiptStale = computed(() => {
  const current = batch.value
  if (!current || current.status === 'running') return false
  return current.endRevision !== null && liveRevision.value !== current.endRevision
})

const batchHeadline = computed(() => {
  const current = batch.value
  if (!current) return ''
  if (current.status === 'running') {
    // 本页发起时由点击后立刻置为运行；刷新遗留的回执按「已中止」展示。
    return batchRunning.value ? `正在批量${current.action}…` : `上次批量${current.action}已中止`
  }
  if (current.status === 'cancelled') {
    return current.interrupted
      ? '上次批量提交已中断：仅保留中断前已确认的受理范围'
      : '已取消：本批仅受理取消前已确认的部分'
  }
  return `批量${current.action}完成`
})

const batchPercent = computed(() => {
  const current = batch.value
  if (!current || current.totalCandidates === 0) return 0
  return Math.min(100, Math.round((current.processed / current.totalCandidates) * 100))
})

// 只看本批候选范围内、且尚未受理的记录，逐条说明为何未受理。
const pendingCandidates = computed(() => {
  const current = batch.value
  if (!current) return []
  const accepted = new Set(current.accepted.map((entry) => entry.id))
  const rejected = new Map(current.rejected.map((entry) => [entry.id, entry.reason]))
  return current.snapshot
    .filter((entry) => !accepted.has(entry.id))
    .map((entry) => ({ id: entry.id, status: entry.status, reason: rejected.get(entry.id) ?? '' }))
})

const batchStatusCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const entry of pendingCandidates.value) {
    counts.set(entry.status, (counts.get(entry.status) ?? 0) + 1)
  }
  return [...counts.entries()].map(([status, count]) => ({ status, count }))
})

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])

const domainStats = computed(() => {
  try {
    const domain = domainFor(meta.key)
    if (typeof domain.calculateStats === 'function') {
      return domain.calculateStats(rows.value)
    }
    return null
  } catch {
    return null
  }
})

const domainStatsText = computed(() => {
  const ds = domainStats.value
  if (!ds) return ''
  const lines: string[] = []
  for (const [key, value] of Object.entries(ds)) {
    if (typeof value === 'number') {
      const label = key.replace(/([A-Z])/g, ' $1').trim()
        .replace(/^./, (s: string) => s.toUpperCase())
      lines.push(`${label}: ${Math.round(value)}`)
    } else if (typeof value === 'string' && value) {
      lines.push(`${key}: ${value}`)
    }
  }
  return lines.slice(0, 5).join(' ｜ ')
})

const perfLabel = computed(() => {
  const ds = domainStats.value as Record<string, unknown> | null
  if (!ds) return '—'
  try {
    const domain = domainFor(meta.key) as Record<string, unknown>
    if (typeof domain.classifyPerformance === 'function' && ds.avgLoadTime !== undefined) {
      const level = (domain.classifyPerformance as (v: number) => string)(ds.avgLoadTime as number)
      const labels: Record<string, string> = { excellent: '优秀', good: '良好', needs_improvement: '需改进', poor: '差' }
      return labels[level] ?? level
    }
    if (typeof domain.classifyLcpPerformance === 'function' && ds.avgLcpTime !== undefined) {
      return (domain.classifyLcpPerformance as (v: number) => string)(ds.avgLcpTime as number)
    }
    if (typeof domain.classifyFcpPerformance === 'function' && ds.avgFcpTime !== undefined) {
      return (domain.classifyFcpPerformance as (v: number) => string)(ds.avgFcpTime as number)
    }
  } catch { /* noop */ }
  return '—'
})

const perfClass = computed(() => {
  const label = perfLabel.value
  if (label === '优秀' || label === 'good') return 'pass-tag'
  if (label === '良好' || label === 'normal' || label === 'needs_improvement') return 'warn-tag'
  if (label === '差' || label === 'poor') return 'fail-tag'
  return ''
})

const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

function applyAccepted(updated: EntryRow[]) {
  if (!updated.length) return
  const byId = new Map(updated.map((row) => [Number(row.id), row]))
  rows.value = rows.value.map((row) => byId.get(Number(row.id)) ?? row)
}

function batchOptions(): BatchRunOptions {
  return {
    onProgress: (receipt) => {
      // 用浅拷贝替换引用，确保每个分片的进度都会触发渲染，
      // 而不是依赖受理行更新顺带刷新。
      batch.value = { ...receipt }
      batchRunning.value = receipt.status === 'running'
      if (receipt.status !== 'running' && lookupNumber.value.trim()) {
        lookupResult.value = inspectReceipt(receipt, meta.key, Number(lookupNumber.value))
      }
    },
    onAccepted: applyAccepted,
  }
}

function batchConfirm() {
  if (batchRunning.value) return
  errorMessage.value = ''
  lookupResult.value = null
  const handle = startBatchRun(meta.key, '提交确认', batchOptions())
  activeBatch = handle
  batch.value = { ...handle.receipt }
  batchRunning.value = true
  void handle.promise.then((receipt) => {
    if (activeBatch === handle) activeBatch = null
    batch.value = { ...receipt }
    batchRunning.value = false
    liveRevision.value = currentRevision()
    // 结束/取消后只拉一次完整列表；运行中靠 onAccepted 就地更新。
    void reload()
  })
}

function cancelBatch() {
  // 取消立即冻结受理范围；已在处理中的分片也不会再追加受理。
  activeBatch?.cancel()
}

function dismissBatch() {
  if (batchRunning.value) return
  batch.value = null
  lookupResult.value = null
}

function downloadReceipt() {
  try {
    downloadBatchReceipt(batch.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '回执下载失败'
  }
}

function lookupId() {
  const id = Number(lookupNumber.value)
  if (!Number.isFinite(id) || !lookupNumber.value.trim()) {
    lookupResult.value = null
    return
  }
  lookupResult.value = inspectReceipt(batch.value, meta.key, id)
}

async function resetCurrentModule() {
  if (batchRunning.value) return
  if (confirm(`确定要重置${meta.name}模块为初始示例数据吗？`)) {
    resetModule(meta.key)
    await reload()
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    liveRevision.value = currentRevision()
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

// 另一个标签页改动数据时刷新列表，并更新列表版本号；
// 批处理运行中不刷列表（回执冻结自己的范围），但版本号照记，结束后可核对。
function scheduleExternalReload() {
  liveRevision.value = currentRevision()
  if (batchRunning.value) return
  if (externalReloadTimer) clearTimeout(externalReloadTimer)
  externalReloadTimer = setTimeout(() => {
    externalReloadTimer = null
    void reload()
  }, 200)
}

let stopExternalWatch: (() => void) | null = null

onMounted(() => {
  void reload()
  stopExternalWatch = onExternalChange(scheduleExternalReload)
})

onBeforeUnmount(() => {
  activeBatch?.cancel()
  activeBatch = null
  stopExternalWatch?.()
  if (externalReloadTimer) clearTimeout(externalReloadTimer)
})
</script>