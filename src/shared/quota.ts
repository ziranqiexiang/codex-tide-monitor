import type { QuotaState, QuotaWindow, QuotaWindowKind } from './types'

export const QUOTA_STALE_AFTER_MS = 30 * 60 * 1_000

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function safeText(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > 64 ||
    trimmed.includes('@') ||
    /(?:bearer|token|secret|sk-[a-z0-9_-]+)/iu.test(trimmed)
  ) {
    return fallback
  }

  return trimmed
}

function safeId(value: unknown, fallback: string): string {
  const text = safeText(value, fallback)
  const normalized = text.replace(/[^\p{L}\p{N}_.-]+/gu, '-').replace(/^-+|-+$/g, '')
  return normalized || fallback
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value))
}

function normalizeEpochMilliseconds(value: unknown): number | null {
  const timestamp = finiteNumber(value)
  if (timestamp === null || timestamp <= 0) return null
  // App Server documents Unix seconds. Accept milliseconds too so recorded
  // fixtures and future protocol changes cannot create dates in 1970.
  return timestamp < 10_000_000_000 ? Math.round(timestamp * 1_000) : Math.round(timestamp)
}

function classifyWindow(durationMins: number): {
  kind: QuotaWindowKind
  label: string
} {
  if (durationMins === 300) return { kind: 'fiveHour', label: '5 小时额度' }
  if (durationMins === 10_080) return { kind: 'weekly', label: '每周额度' }

  if (durationMins % 1_440 === 0) {
    return { kind: 'custom', label: `${durationMins / 1_440} 天额度` }
  }
  if (durationMins >= 60) {
    const hours = Number((durationMins / 60).toFixed(1))
    return { kind: 'custom', label: `${hours} 小时额度` }
  }
  return { kind: 'custom', label: `${durationMins} 分钟额度` }
}

function parseWindow(
  rawWindow: unknown,
  bucket: JsonRecord,
  bucketKey: string,
  slot: 'primary' | 'secondary',
  fetchedAt: number
): QuotaWindow | null {
  if (!isRecord(rawWindow)) return null

  const used = finiteNumber(rawWindow.usedPercent)
  const duration = finiteNumber(rawWindow.windowDurationMins)
  if (used === null || duration === null || duration <= 0) return null

  const windowDurationMins = Math.round(duration)
  const usedPercent = clampPercent(used)
  const classification = classifyWindow(windowDurationMins)
  const limitName = safeText(bucket.limitName, '')
  const limitId = safeId(bucket.limitId, bucketKey)
  const bucketLabel =
    limitName && limitName.toLocaleLowerCase() !== 'codex'
      ? `${limitName} · ${classification.label}`
      : classification.label

  return {
    id: `${limitId}:${slot}:${windowDurationMins}`,
    kind: classification.kind,
    label: bucketLabel,
    usedPercent,
    remainingPercent: 100 - usedPercent,
    windowDurationMins,
    resetsAt: normalizeEpochMilliseconds(rawWindow.resetsAt),
    fetchedAt,
    stale: false
  }
}

function unwrapPayload(input: unknown): JsonRecord {
  if (!isRecord(input)) return {}
  return isRecord(input.result) ? input.result : input
}

function collectBuckets(payload: JsonRecord): Array<[string, JsonRecord]> {
  const byLimitId = payload.rateLimitsByLimitId
  if (isRecord(byLimitId)) {
    const buckets = Object.entries(byLimitId).filter(
      (entry): entry is [string, JsonRecord] => isRecord(entry[1])
    )
    if (buckets.length > 0) return buckets
  }

  return isRecord(payload.rateLimits) ? [['codex', payload.rateLimits]] : []
}

function readPlanType(payload: JsonRecord, buckets: Array<[string, JsonRecord]>): string | null {
  const topLevel = safeText(payload.planType, '')
  if (topLevel) return topLevel

  for (const [, bucket] of buckets) {
    const planType = safeText(bucket.planType, '')
    if (planType) return planType
  }
  return null
}

function readResetCredits(payload: JsonRecord): number | null {
  if (!isRecord(payload.rateLimitResetCredits)) return null
  const count = finiteNumber(payload.rateLimitResetCredits.availableCount)
  return count === null ? null : Math.max(0, Math.floor(count))
}

export function createUnavailableQuotaState(
  error: string | null = null,
  lastUpdatedAt: number | null = null
): QuotaState {
  return {
    status: 'unavailable',
    windows: [],
    planType: null,
    resetCreditsAvailable: null,
    lastUpdatedAt,
    error
  }
}

/**
 * Converts both the compatibility `rateLimits` view and the authoritative
 * `rateLimitsByLimitId` view into renderer-safe quota windows.
 */
export function parseRateLimitsPayload(input: unknown, fetchedAt = Date.now()): QuotaState {
  const payload = unwrapPayload(input)
  const buckets = collectBuckets(payload)
  const windows: QuotaWindow[] = []

  for (const [rawBucketKey, bucket] of buckets) {
    const bucketKey = safeId(rawBucketKey, `bucket-${windows.length + 1}`)
    const primary = parseWindow(bucket.primary, bucket, bucketKey, 'primary', fetchedAt)
    const secondary = parseWindow(bucket.secondary, bucket, bucketKey, 'secondary', fetchedAt)
    if (primary) windows.push(primary)
    if (secondary) windows.push(secondary)
  }

  windows.sort((left, right) => {
    const kindOrder: Record<QuotaWindowKind, number> = {
      fiveHour: 0,
      weekly: 1,
      custom: 2
    }
    return (
      kindOrder[left.kind] - kindOrder[right.kind] ||
      left.windowDurationMins - right.windowDurationMins ||
      left.id.localeCompare(right.id)
    )
  })

  return {
    status: windows.length > 0 ? 'ready' : 'unavailable',
    windows,
    planType: readPlanType(payload, buckets),
    resetCreditsAvailable: readResetCredits(payload),
    lastUpdatedAt: windows.length > 0 ? fetchedAt : null,
    error: windows.length > 0 ? null : '未收到可识别的额度窗口'
  }
}

/**
 * Notifications may contain only one changed bucket. Merge them into the last
 * complete read without guessing values for windows that have never been seen.
 */
export function mergeQuotaStates(previous: QuotaState, incoming: QuotaState): QuotaState {
  if (incoming.windows.length === 0) return previous

  const merged = new Map(previous.windows.map((window) => [window.id, window]))
  for (const window of incoming.windows) merged.set(window.id, window)

  const windows = [...merged.values()].sort(
    (left, right) =>
      left.windowDurationMins - right.windowDurationMins || left.id.localeCompare(right.id)
  )

  return {
    status: 'ready',
    windows,
    planType: incoming.planType ?? previous.planType,
    resetCreditsAvailable:
      incoming.resetCreditsAvailable ?? previous.resetCreditsAvailable,
    lastUpdatedAt: incoming.lastUpdatedAt ?? previous.lastUpdatedAt,
    error: null
  }
}

/**
 * A full read can temporarily omit one of the user's usual windows. Keep such
 * a window only for the bounded cache period and label the aggregate stale.
 */
export function reconcileQuotaSnapshot(
  previous: QuotaState,
  incoming: QuotaState,
  now = Date.now(),
  staleAfterMs = QUOTA_STALE_AFTER_MS
): QuotaState {
  if (incoming.windows.length === 0) {
    return markQuotaReadFailure(
      previous,
      incoming.error ?? '未收到可识别的额度窗口',
      now,
      staleAfterMs
    )
  }

  const incomingIds = new Set(incoming.windows.map((window) => window.id))
  const retained = previous.windows
    .filter(
      (window) =>
        !incomingIds.has(window.id) && now - window.fetchedAt < staleAfterMs
    )
    .map((window) => ({ ...window, stale: true }))

  if (retained.length === 0) return incoming

  return {
    ...incoming,
    status: 'stale',
    windows: [...incoming.windows, ...retained].sort(
      (left, right) =>
        left.windowDurationMins - right.windowDurationMins ||
        left.id.localeCompare(right.id)
    ),
    error: '部分额度窗口暂未更新'
  }
}

/**
 * Keeps the last trustworthy values after a read/connection failure. At the
 * 30-minute boundary the service becomes unavailable, while stale windows stay
 * available for an explicitly labelled last-known-value display.
 */
export function markQuotaReadFailure(
  previous: QuotaState | null,
  error: string,
  now = Date.now(),
  staleAfterMs = QUOTA_STALE_AFTER_MS
): QuotaState {
  if (!previous || previous.lastUpdatedAt === null || previous.windows.length === 0) {
    return createUnavailableQuotaState(error)
  }

  const expired = now - previous.lastUpdatedAt >= staleAfterMs
  if (expired) {
    return {
      ...previous,
      status: 'unavailable',
      windows: [],
      error
    }
  }

  return {
    ...previous,
    status: 'stale',
    windows: previous.windows.map((window) => ({ ...window, stale: true })),
    error
  }
}

export function expireQuotaState(
  state: QuotaState,
  now = Date.now(),
  staleAfterMs = QUOTA_STALE_AFTER_MS
): QuotaState {
  if (
    state.lastUpdatedAt === null ||
    state.windows.length === 0 ||
    now - state.lastUpdatedAt < staleAfterMs
  ) {
    return state
  }

  return {
    ...state,
    status: 'unavailable',
    windows: [],
    error: state.error ?? '额度数据已超过 30 分钟未更新'
  }
}
