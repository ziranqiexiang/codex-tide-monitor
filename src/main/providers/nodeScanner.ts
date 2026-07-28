import {
  calculateJitter,
  calculateNodeScore,
  decideNodeSwitch,
  rankCandidates,
  type NodeScoreInput
} from '../../shared/scoring'
import type {
  AppSettings,
  NodeHealth,
  ScanCandidate,
  ScanMode,
  ScanProgress,
  SwitchResult
} from '../../shared/types'
import { ClashClient, type ProxyCatalog } from './clashClient'

const HARD_SCAN_TIMEOUT_MS = 40_000
const PREVIEW_SCAN_TIMEOUT_MS = 20_000
const PREVIEW_CONCURRENCY = 12
const PREVIEW_TIMEOUT_MS = 2_500
const COARSE_CONCURRENCY = 8
const DEEP_CANDIDATE_LIMIT = 5
const COARSE_TIMEOUT_MS = 3_500
const DEEP_TIMEOUT_MS = 4_500
const DEFAULT_CHATGPT_URL = 'https://chatgpt.com'
const DEFAULT_LATENCY_URL = 'https://www.gstatic.com/generate_204'

interface CandidateBenchmark extends ScanCandidate {
  stability: number
}

interface ReliabilityRecord {
  successes: number
  attempts: number
}

type ProgressListener = (progress: ScanProgress) => void

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function abortError(reason = '操作已取消'): Error {
  const error = new Error(reason)
  error.name = 'AbortError'
  return error
}

async function settleNumber(task: Promise<number>): Promise<number | null> {
  try {
    return await task
  } catch {
    return null
  }
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const output = new Array<R>(items.length)
  let cursor = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      const item = items[index]
      if (item !== undefined) output[index] = await worker(item, index)
    }
  })
  await Promise.all(runners)
  return output
}

function waitForSettle(signal: AbortSignal, milliseconds = 120): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, milliseconds)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function emptyResult(reason: string, mode: ScanMode): SwitchResult {
  return {
    mode,
    previousNode: null,
    targetNode: null,
    switched: false,
    verified: false,
    rolledBack: false,
    reason,
    scoreDelta: null,
    completedAt: Date.now()
  }
}

export class NodeScanner {
  private controller: AbortController | null = null
  private activeRun: Promise<SwitchResult> | null = null
  private cancelledByUser = false
  private scanStartedAt: number | null = null
  private scanMode: ScanMode = 'preview'
  private readonly reliability = new Map<string, ReliabilityRecord>()

  constructor(private readonly client: ClashClient) {}

  start(
    settings: AppSettings,
    onProgress: ProgressListener = () => undefined,
    mode: ScanMode = 'switch'
  ): Promise<SwitchResult> {
    if (this.activeRun) {
      return Promise.resolve(emptyResult('节点扫描已在进行中', mode))
    }
    if (mode === 'switch' && !settings.deepScanAcknowledged) {
      return Promise.resolve(emptyResult('请先确认择优完成后可能切换一次节点', mode))
    }

    this.controller = new AbortController()
    this.cancelledByUser = false
    this.scanStartedAt = Date.now()
    this.scanMode = mode
    const hardTimeoutMs = mode === 'preview' ? PREVIEW_SCAN_TIMEOUT_MS : HARD_SCAN_TIMEOUT_MS
    const timer = setTimeout(
      () => this.controller?.abort(abortError(`节点扫描超过 ${hardTimeoutMs / 1_000} 秒`)),
      hardTimeoutMs
    )
    const run = (mode === 'preview'
      ? this.runPreview(settings, onProgress, this.controller.signal)
      : this.runSwitch(settings, onProgress, this.controller.signal)
    ).finally(() => {
      clearTimeout(timer)
      this.controller = null
      this.activeRun = null
      this.scanStartedAt = null
    })
    this.activeRun = run
    return run
  }

  async cancel(): Promise<void> {
    this.cancelledByUser = true
    this.controller?.abort(abortError('用户取消节点扫描'))
    await this.activeRun
  }

  async probeCurrent(): Promise<NodeHealth> {
    const measuredAt = Date.now()
    try {
      const catalog = await this.client.getProxyCatalog()
      if (!catalog.currentNode) throw new Error('当前 Selector 没有选中的节点')
      const latencySamples: number[] = []
      let successes = 0
      for (let round = 0; round < 3; round += 1) {
        const [chatgpt, gstatic] = await Promise.all([
          settleNumber(
            this.client.measureDelay(catalog.currentNode, DEFAULT_CHATGPT_URL, COARSE_TIMEOUT_MS)
          ),
          settleNumber(
            this.client.measureDelay(catalog.currentNode, DEFAULT_LATENCY_URL, COARSE_TIMEOUT_MS)
          )
        ])
        for (const latency of [chatgpt, gstatic]) {
          if (latency !== null) {
            successes += 1
            latencySamples.push(latency)
          }
        }
      }

      const reachability = successes / 6
      const latencyMs = mean(latencySamples)
      const jitterMs = calculateJitter(latencySamples)
      const score = calculateNodeScore(
        {
          reachability,
          latencyMs,
          jitterMs,
          downloadMbps: null,
          uploadMbps: null,
          stability: reachability
        },
        { normalizeAvailable: true }
      )
      return {
        status: successes > 0 ? 'ready' : 'unavailable',
        state: successes === 0 ? 'unavailable' : score >= 80 ? 'healthy' : score >= 60 ? 'warning' : 'critical',
        mode: catalog.mode,
        selector: catalog.selector,
        currentNode: catalog.currentNode,
        candidateCount: catalog.candidates.length,
        benchmark: {
          latencyMs,
          jitterMs,
          reachability,
          downloadMbps: null,
          uploadMbps: null,
          score,
          measuredAt
        },
        lastProbeAt: measuredAt,
        error: successes > 0 ? null : '当前节点无法访问 ChatGPT 与基础连通性测试地址'
      }
    } catch (error) {
      return {
        status: 'unavailable',
        state: 'unavailable',
        mode: null,
        selector: null,
        currentNode: null,
        candidateCount: 0,
        benchmark: null,
        lastProbeAt: measuredAt,
        error: error instanceof Error ? error.message : '当前节点健康探测失败'
      }
    }
  }

  private async runPreview(
    settings: AppSettings,
    onProgress: ProgressListener,
    signal: AbortSignal
  ): Promise<SwitchResult> {
    let snapshot: ProxyCatalog | null = null
    let candidates: CandidateBenchmark[] = []
    try {
      snapshot = await this.client.getProxyCatalog(settings.selectorName, signal)
      if (signal.aborted) throw abortError()
      if (snapshot.candidates.length === 0) throw new Error('当前 Selector 中没有可测速的候选节点')

      this.report(onProgress, {
        phase: 'coarse',
        completed: 0,
        total: snapshot.candidates.length,
        message: `安全测速 ${snapshot.candidates.length} 个候选，不会切换节点`,
        candidates: [],
        startedAt: this.scanStartedAt
      })

      let completed = 0
      const measured: CandidateBenchmark[] = []
      candidates = await mapConcurrent(
        snapshot.candidates,
        PREVIEW_CONCURRENCY,
        async (name) => {
          if (signal.aborted) throw abortError()
          const result = await this.previewProbe(name, settings, signal)
          completed += 1
          measured.push(result)
          this.report(onProgress, {
            phase: 'coarse',
            completed,
            total: snapshot?.candidates.length ?? 0,
            message: `仅测速进度 ${completed}/${snapshot?.candidates.length ?? 0}`,
            candidates: rankCandidates(measured),
            startedAt: this.scanStartedAt
          })
          return result
        }
      )

      const ranked = rankCandidates(candidates.filter((candidate) => candidate.reachability > 0))
      const best = ranked[0]
      if (!best) throw new Error('所有候选节点均无法访问关键测试地址')
      const current = candidates.find((candidate) => candidate.name === snapshot?.currentNode)
      const scoreDelta = current ? Math.round((best.score - current.score) * 10) / 10 : null
      const result: SwitchResult = {
        mode: 'preview',
        previousNode: snapshot.currentNode,
        targetNode: best.name,
        switched: false,
        verified: false,
        rolledBack: false,
        reason:
          best.name === snapshot.currentNode
            ? `仅测速完成：当前节点 ${best.name} 排名最高，未切换`
            : `仅测速完成：推荐 ${best.name}，当前节点未改变`,
        scoreDelta,
        completedAt: Date.now()
      }
      this.complete(onProgress, result, candidates)
      return result
    } catch (error) {
      const reason = this.cancelledByUser
        ? '仅测速已取消，节点未改变'
        : isAbort(error)
          ? '仅测速超过 20 秒，已停止且未切换节点'
          : error instanceof Error
            ? error.message
            : '仅测速失败'
      const result: SwitchResult = {
        mode: 'preview',
        previousNode: snapshot?.currentNode ?? null,
        targetNode: null,
        switched: false,
        verified: false,
        rolledBack: false,
        reason,
        scoreDelta: null,
        completedAt: Date.now()
      }
      this.report(onProgress, {
        phase: this.cancelledByUser ? 'cancelled' : 'failed',
        completed: 0,
        total: snapshot?.candidates.length ?? 0,
        message: reason,
        candidates: rankCandidates(candidates),
        startedAt: this.scanStartedAt
      })
      return result
    }
  }

  private async runSwitch(
    settings: AppSettings,
    onProgress: ProgressListener,
    signal: AbortSignal
  ): Promise<SwitchResult> {
    let snapshot: ProxyCatalog | null = null
    let transientSelection: string | null = null
    let targetNode: string | null = null
    let scoreDelta: number | null = null

    try {
      snapshot = await this.client.getProxyCatalog(settings.selectorName, signal)
      if (signal.aborted) throw abortError()
      if (!snapshot.currentNode) throw new Error('当前 Selector 没有选中的节点，无法安全回滚')
      if (snapshot.candidates.length === 0) throw new Error('当前 Selector 中没有可测速的候选节点')

      this.report(onProgress, {
        phase: 'coarse',
        completed: 0,
        total: snapshot.candidates.length,
        message: `正在并发粗筛 ${snapshot.candidates.length} 个候选节点`,
        candidates: [],
        startedAt: this.scanStartedAt
      })

      let coarseCompleted = 0
      const coarseSoFar: CandidateBenchmark[] = []
      const coarse = await mapConcurrent(
        snapshot.candidates,
        COARSE_CONCURRENCY,
        async (name) => {
          if (signal.aborted) throw abortError()
          const result = await this.coarseProbe(name, settings, signal)
          coarseCompleted += 1
          coarseSoFar.push(result)
          this.report(onProgress, {
            phase: 'coarse',
            completed: coarseCompleted,
            total: snapshot?.candidates.length ?? 0,
            message: `粗筛进度 ${coarseCompleted}/${snapshot?.candidates.length ?? 0}`,
            candidates: rankCandidates(coarseSoFar),
            startedAt: this.scanStartedAt
          })
          return result
        }
      )

      const reachable = rankCandidates(coarse.filter((candidate) => candidate.reachability > 0))
      if (reachable.length === 0) throw new Error('所有候选节点均无法访问关键测试地址')
      const deepNames = this.chooseDeepCandidates(
        reachable.map((candidate) => candidate.name),
        snapshot.currentNode
      )
      const deepResults: CandidateBenchmark[] = []

      for (let index = 0; index < deepNames.length; index += 1) {
        if (signal.aborted) throw abortError()
        const name = deepNames[index]
        if (!name) continue
        this.report(onProgress, {
          phase: 'deep',
          completed: index,
          total: deepNames.length,
          message: `无切换复测 ${name}（${index + 1}/${deepNames.length}）`,
          candidates: rankCandidates(deepResults),
          startedAt: this.scanStartedAt
        })

        const benchmark = await this.deepProbe(name, settings, signal)
        deepResults.push(benchmark)
        this.report(onProgress, {
          phase: 'deep',
          completed: index + 1,
          total: deepNames.length,
          message: `${name} 候选复测完成，当前节点未改变`,
          candidates: rankCandidates(deepResults),
          startedAt: this.scanStartedAt
        })
      }

      const eligible = rankCandidates(
        deepResults.filter((candidate) => candidate.eligible)
      )
      const target = eligible[0]
      if (!target) {
        const result: SwitchResult = {
          mode: 'switch',
          previousNode: snapshot.currentNode,
          targetNode: null,
          switched: false,
          verified: false,
          rolledBack: false,
          reason: '没有候选节点达到 75 分且关键地址可达的安全门槛',
          scoreDelta: null,
          completedAt: Date.now()
        }
        this.complete(onProgress, result, deepResults)
        return result
      }

      targetNode = target.name
      const current = deepResults.find((candidate) => candidate.name === snapshot?.currentNode)
      const currentScore = current?.score ?? 0
      const decision = decideNodeSwitch(
        target.score,
        currentScore,
        target.name === snapshot.currentNode
      )
      scoreDelta = decision.scoreDelta
      if (!decision.shouldSwitch) {
        const result: SwitchResult = {
          mode: 'switch',
          previousNode: snapshot.currentNode,
          targetNode: target.name,
          switched: false,
          verified: target.name === snapshot.currentNode,
          rolledBack: false,
          reason: decision.reason,
          scoreDelta,
          completedAt: Date.now()
        }
        this.complete(onProgress, result, deepResults)
        return result
      }

      this.report(onProgress, {
        phase: 'verifying',
        completed: 0,
        total: 1,
        message: `正在切换并验证 ${target.name}`,
        candidates: rankCandidates(deepResults),
        startedAt: this.scanStartedAt
      })
      if (transientSelection !== target.name) {
        transientSelection = target.name
        await this.client.selectNode(snapshot.selector, target.name, signal)
        await waitForSettle(signal)
      }
      const verified = await this.client.verifySelection(
        snapshot.selector,
        target.name,
        settings.probeEndpoints.chatgpt,
        signal
      )
      if (!verified) {
        const rolledBack = await this.tryRestore(snapshot, transientSelection)
        const result: SwitchResult = {
          mode: 'switch',
          previousNode: snapshot.currentNode,
          targetNode: target.name,
          switched: false,
          verified: false,
          rolledBack,
          reason: rolledBack
            ? '新节点验证失败，已恢复原节点'
            : '新节点验证失败，且自动恢复原节点失败，请立即检查 Clash',
          scoreDelta,
          completedAt: Date.now()
        }
        this.complete(onProgress, result, deepResults, 'failed')
        return result
      }

      const result: SwitchResult = {
        mode: 'switch',
        previousNode: snapshot.currentNode,
        targetNode: target.name,
        switched: true,
        verified: true,
        rolledBack: false,
        reason: decision.reason,
        scoreDelta,
        completedAt: Date.now()
      }
      this.complete(onProgress, result, deepResults)
      return result
    } catch (error) {
      const changedSelection =
        snapshot !== null &&
        transientSelection !== null &&
        transientSelection !== snapshot.currentNode
      const rolledBack =
        snapshot && changedSelection ? await this.tryRestore(snapshot, transientSelection) : false
      const wasAborted = isAbort(error)
      const reason = this.cancelledByUser
        ? '节点扫描已取消'
        : wasAborted
          ? '节点扫描超过 40 秒，已停止'
          : error instanceof Error
            ? error.message
            : '节点扫描失败'
      const result: SwitchResult = {
        mode: 'switch',
        previousNode: snapshot?.currentNode ?? null,
        targetNode,
        switched: false,
        verified: false,
        rolledBack,
        reason:
          changedSelection && !rolledBack
            ? `${reason}；恢复原节点失败，请立即检查 Clash`
            : reason,
        scoreDelta,
        completedAt: Date.now()
      }
      this.report(onProgress, {
        phase: this.cancelledByUser ? 'cancelled' : 'failed',
        completed: 0,
        total: 0,
        message: result.reason,
        candidates: [],
        startedAt: this.scanStartedAt
      })
      return result
    }
  }

  private async coarseProbe(
    name: string,
    settings: AppSettings,
    signal: AbortSignal,
    normalizeAvailable = false
  ): Promise<CandidateBenchmark> {
    const [chatgptLatency, baseLatency] = await Promise.all([
      settleNumber(
        this.client.measureDelay(
          name,
          settings.probeEndpoints.chatgpt,
          COARSE_TIMEOUT_MS,
          signal
        )
      ),
      settleNumber(
        this.client.measureDelay(
          name,
          settings.probeEndpoints.latency,
          COARSE_TIMEOUT_MS,
          signal
        )
      )
    ])
    if (signal.aborted) throw abortError()
    const latencies = [chatgptLatency, baseLatency].filter(
      (value): value is number => value !== null
    )
    const reachability = latencies.length / 2
    const input: NodeScoreInput = {
      reachability,
      latencyMs: mean(latencies),
      jitterMs: calculateJitter(latencies),
      downloadMbps: null,
      uploadMbps: null,
      stability: reachability
    }
    return {
      name,
      score: calculateNodeScore(input, { normalizeAvailable }),
      latencyMs: input.latencyMs,
      jitterMs: input.jitterMs,
      reachability,
      downloadMbps: null,
      uploadMbps: null,
      stability: reachability,
      eligible: false
    }
  }

  private async previewProbe(
    name: string,
    settings: AppSettings,
    signal: AbortSignal
  ): Promise<CandidateBenchmark> {
    const latencyMs = await settleNumber(
      this.client.measureDelay(
        name,
        settings.probeEndpoints.chatgpt,
        PREVIEW_TIMEOUT_MS,
        signal
      )
    )
    if (signal.aborted) throw abortError()
    const reachability = latencyMs === null ? 0 : 1
    const input: NodeScoreInput = {
      reachability,
      latencyMs,
      jitterMs: null,
      downloadMbps: null,
      uploadMbps: null,
      stability: reachability
    }
    return {
      name,
      score: calculateNodeScore(input, { normalizeAvailable: true }),
      latencyMs,
      jitterMs: null,
      reachability,
      downloadMbps: null,
      uploadMbps: null,
      stability: reachability,
      eligible: false
    }
  }

  private async deepProbe(
    name: string,
    settings: AppSettings,
    signal: AbortSignal
  ): Promise<CandidateBenchmark> {
    const latencies: number[] = []
    let successes = 0
    for (let round = 0; round < 3; round += 1) {
      if (signal.aborted) throw abortError()
      const [chatgpt, base] = await Promise.all([
        settleNumber(
          this.client.measureDelay(
            name,
            settings.probeEndpoints.chatgpt,
            DEEP_TIMEOUT_MS,
            signal
          )
        ),
        settleNumber(
          this.client.measureDelay(
            name,
            settings.probeEndpoints.latency,
            DEEP_TIMEOUT_MS,
            signal
          )
        )
      ])
      for (const latency of [chatgpt, base]) {
        if (latency !== null) {
          successes += 1
          latencies.push(latency)
        }
      }
    }

    const reachability = successes / 6
    const history = this.reliability.get(name) ?? { successes: 0, attempts: 0 }
    history.successes += successes
    history.attempts += 6
    this.reliability.set(name, history)
    const stability = history.attempts === 0 ? reachability : history.successes / history.attempts
    const input: NodeScoreInput = {
      reachability,
      latencyMs: mean(latencies),
      jitterMs: calculateJitter(latencies),
      downloadMbps: null,
      uploadMbps: null,
      stability
    }
    const score = calculateNodeScore(input, { normalizeAvailable: true })
    return {
      name,
      score,
      latencyMs: input.latencyMs,
      jitterMs: input.jitterMs,
      reachability,
      downloadMbps: null,
      uploadMbps: null,
      stability,
      eligible: reachability >= 2 / 3 && score >= 75
    }
  }

  private chooseDeepCandidates(rankedNames: readonly string[], currentNode: string): string[] {
    const selected = rankedNames.slice(0, DEEP_CANDIDATE_LIMIT)
    if (selected.includes(currentNode)) return selected
    if (selected.length === DEEP_CANDIDATE_LIMIT) selected[selected.length - 1] = currentNode
    else selected.push(currentNode)
    return [...new Set(selected)]
  }

  private async restore(snapshot: ProxyCatalog, transientSelection: string | null): Promise<void> {
    if (transientSelection === null || transientSelection === snapshot.currentNode) return
    await this.client.selectNode(snapshot.selector, snapshot.currentNode as string)
  }

  private async tryRestore(
    snapshot: ProxyCatalog,
    transientSelection: string | null
  ): Promise<boolean> {
    try {
      await this.restore(snapshot, transientSelection)
      return true
    } catch {
      return false
    }
  }

  private report(listener: ProgressListener, progress: Omit<ScanProgress, 'mode'>): void {
    try {
      listener({ ...progress, mode: this.scanMode })
    } catch {
      // UI 回调不能破坏扫描和回滚事务。
    }
  }

  private complete(
    listener: ProgressListener,
    result: SwitchResult,
    candidates: readonly ScanCandidate[],
    phase: 'completed' | 'failed' = 'completed'
  ): void {
    this.report(listener, {
      phase,
      completed: candidates.length,
      total: candidates.length,
      message: result.reason,
      candidates: rankCandidates(candidates),
      startedAt: this.scanStartedAt
    })
  }
}
