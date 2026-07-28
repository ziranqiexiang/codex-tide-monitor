import type {
  AppSettings,
  HealthState,
  NodeHealth,
  QuotaWindow,
  QuotaWindowKind,
  ServiceStatus
} from '../../shared/types'

export type QuotaTone = 'good' | 'watch' | 'warning' | 'critical' | 'unavailable'

export function quotaByKind(
  windows: QuotaWindow[],
  kind: Exclude<QuotaWindowKind, 'custom'>
): QuotaWindow | null {
  return windows.find((window) => window.kind === kind) ?? null
}

export function isCredibleQuota(window: QuotaWindow, status: ServiceStatus): boolean {
  return status === 'ready' && !window.stale && Number.isFinite(window.remainingPercent)
}

export function urgentQuota(windows: QuotaWindow[], status: ServiceStatus): QuotaWindow | null {
  const credible = windows.filter((window) => isCredibleQuota(window, status))
  if (credible.length === 0) return null

  return credible.reduce((lowest, current) =>
    current.remainingPercent < lowest.remainingPercent ? current : lowest
  )
}

export function quotaTone(remaining: number | null, settings: AppSettings): QuotaTone {
  if (remaining === null || !Number.isFinite(remaining)) return 'unavailable'
  if (remaining < settings.quotaCriticalPercent) return 'critical'
  if (remaining < settings.quotaWarningPercent) return 'warning'
  if (remaining < 50) return 'watch'
  return 'good'
}

export function nodeTone(node: NodeHealth, settings: AppSettings): HealthState {
  const score = node.benchmark?.score
  if (node.status !== 'ready' || score === undefined || score === null) return 'unavailable'
  if (score < settings.nodeCriticalScore) return 'critical'
  if (score < settings.nodeWarningScore) return 'warning'
  return 'healthy'
}

export function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value))
}

export function formatRate(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 B/s'
  if (bytesPerSecond >= 1024 ** 2) return `${(bytesPerSecond / 1024 ** 2).toFixed(1)} MB/s`
  if (bytesPerSecond >= 1024) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`
  return `${Math.round(bytesPerSecond)} B/s`
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${Math.round(bytes)} B`
}

export function formatReset(timestamp: number | null): string {
  if (timestamp === null) return '重置时间未知'
  if (timestamp <= Date.now()) return '即将刷新'
  return `${formatExactDateTime(timestamp)} 重置`
}

export function formatExactDateTime(timestamp: number | null): string {
  if (timestamp === null || !Number.isFinite(timestamp)) return '时间未知'
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return '时间未知'
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${date.getMonth() + 1}月${date.getDate()}日 ${hours}:${minutes}`
}

export function formatRelativeTime(timestamp: number | null): string {
  if (timestamp === null) return '尚未测量'
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1_000))
  if (seconds < 60) return `${seconds}秒前`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}分钟前`
  return `${Math.round(minutes / 60)}小时前`
}

export function scanPhaseLabel(phase: string): string {
  switch (phase) {
    case 'coarse':
      return '快速筛选'
    case 'deep':
      return '候选复测'
    case 'verifying':
      return '验证新节点'
    case 'completed':
      return '已完成'
    case 'cancelled':
      return '已取消'
    case 'failed':
      return '测速失败'
    default:
      return '待命'
  }
}
