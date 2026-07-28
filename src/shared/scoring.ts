import type { ScanCandidate } from './types'

export const NODE_SCORE_WEIGHTS = Object.freeze({
  reachability: 40,
  latency: 25,
  jitter: 15,
  download: 10,
  upload: 5,
  stability: 5
})

export interface NodeScoreInput {
  /** 0 到 1，表示探测成功占比。 */
  reachability: number
  latencyMs: number | null
  jitterMs: number | null
  downloadMbps: number | null
  uploadMbps: number | null
  /** 0 到 1，表示近期探测稳定性。 */
  stability: number | null
}

export interface NodeScoreOptions {
  /**
   * 仅用于轻量健康探测：没有测试的指标不参与分母。
   * 深度扫描必须保持 false，以严格执行固定权重。
   */
  normalizeAvailable?: boolean
}

const clamp = (value: number, minimum = 0, maximum = 1): number =>
  Math.min(maximum, Math.max(minimum, Number.isFinite(value) ? value : minimum))

const descendingScore = (value: number, excellent: number, unusable: number): number =>
  clamp(1 - (value - excellent) / (unusable - excellent))

/**
 * 深度扫描的固定权重为 40/25/15/10/5/5。缺失的深测指标按 0 分处理，
 * 避免测试失败的节点因为少测一项反而获利。
 */
export function calculateNodeScore(input: NodeScoreInput, options: NodeScoreOptions = {}): number {
  const metrics: Array<{ value: number | null; weight: number }> = [
    { value: clamp(input.reachability), weight: NODE_SCORE_WEIGHTS.reachability },
    {
      value: input.latencyMs === null ? null : descendingScore(input.latencyMs, 80, 800),
      weight: NODE_SCORE_WEIGHTS.latency
    },
    {
      value: input.jitterMs === null ? null : descendingScore(input.jitterMs, 15, 300),
      weight: NODE_SCORE_WEIGHTS.jitter
    },
    {
      value: input.downloadMbps === null ? null : clamp(input.downloadMbps / 25),
      weight: NODE_SCORE_WEIGHTS.download
    },
    {
      value: input.uploadMbps === null ? null : clamp(input.uploadMbps / 10),
      weight: NODE_SCORE_WEIGHTS.upload
    },
    {
      value: input.stability === null ? null : clamp(input.stability),
      weight: NODE_SCORE_WEIGHTS.stability
    }
  ]

  const weighted = metrics.reduce((total, metric) => total + (metric.value ?? 0) * metric.weight, 0)
  if (!options.normalizeAvailable) {
    return Math.round(clamp(weighted, 0, 100))
  }

  const availableWeight = metrics.reduce(
    (total, metric) => total + (metric.value === null ? 0 : metric.weight),
    0
  )
  return availableWeight === 0 ? 0 : Math.round(clamp((weighted / availableWeight) * 100, 0, 100))
}

export function calculateJitter(latencies: readonly number[]): number | null {
  if (latencies.length < 2) return latencies.length === 1 ? 0 : null
  const mean = latencies.reduce((sum, value) => sum + value, 0) / latencies.length
  const variance =
    latencies.reduce((sum, value) => sum + (value - mean) ** 2, 0) / latencies.length
  return Math.round(Math.sqrt(variance) * 10) / 10
}

export interface SwitchDecision {
  shouldSwitch: boolean
  scoreDelta: number
  reason: string
}

/**
 * 常规情况下新节点至少 75 分且领先 8 分；当前节点低于 60 分时，
 * 只要求新节点达到 75 分并确实更好。
 */
export function decideNodeSwitch(
  targetScore: number,
  currentScore: number,
  targetIsCurrent = false
): SwitchDecision {
  const target = clamp(targetScore, 0, 100)
  const current = clamp(currentScore, 0, 100)
  const scoreDelta = Math.round((target - current) * 10) / 10

  if (targetIsCurrent) {
    return { shouldSwitch: false, scoreDelta: 0, reason: '当前节点已经是最佳候选' }
  }
  if (target < 75) {
    return { shouldSwitch: false, scoreDelta, reason: '没有候选节点达到 75 分安全门槛' }
  }
  if (current < 60 && target > current) {
    return { shouldSwitch: true, scoreDelta, reason: '当前节点严重异常，切换到最高分合格节点' }
  }
  if (scoreDelta < 8) {
    return { shouldSwitch: false, scoreDelta, reason: '最佳候选相对当前节点的提升不足 8 分' }
  }
  return { shouldSwitch: true, scoreDelta, reason: '最佳候选达到安全门槛且提升足够' }
}

export function rankCandidates<T extends Pick<ScanCandidate, 'name' | 'score' | 'reachability'>>(
  candidates: readonly T[]
): T[] {
  return [...candidates].sort(
    (left, right) =>
      right.score - left.score ||
      right.reachability - left.reachability ||
      left.name.localeCompare(right.name, 'zh-CN')
  )
}
