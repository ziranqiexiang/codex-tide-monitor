import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { AppSnapshot, HistoryPoint, HistoryState } from '../../shared/types'
import type { AppLogger } from './logger'

const RETENTION_MS = 24 * 60 * 60 * 1_000
const MAX_POINTS = 1_440

const historyPointSchema = z.object({
  timestamp: z.number().int().nonnegative(),
  fiveHourRemaining: z.number().min(0).max(100).nullable(),
  weeklyRemaining: z.number().min(0).max(100).nullable(),
  nodeScore: z.number().min(0).max(100).nullable(),
  downBps: z.number().nonnegative(),
  upBps: z.number().nonnegative()
})

const historyFileSchema = z.object({
  points: z.array(historyPointSchema).max(MAX_POINTS * 2)
})

export class HistoryStore {
  private readonly historyPath: string
  private points: HistoryPoint[] = []
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(
    userDataPath: string,
    private readonly logger: AppLogger
  ) {
    this.historyPath = join(userDataPath, 'history-24h.json')
  }

  async load(): Promise<HistoryState> {
    try {
      const parsed = historyFileSchema.parse(
        JSON.parse(await readFile(this.historyPath, 'utf8')) as unknown
      )
      this.points = normalizeHistory(parsed.points, Date.now())
    } catch {
      this.points = []
    }
    return this.get()
  }

  append(snapshot: AppSnapshot, timestamp = Date.now()): HistoryState {
    const point = createHistoryPoint(snapshot, timestamp)
    const minuteBucket = Math.floor(timestamp / 60_000)
    const lastPoint = this.points.at(-1)
    if (lastPoint && Math.floor(lastPoint.timestamp / 60_000) === minuteBucket) {
      this.points[this.points.length - 1] = point
    } else {
      this.points.push(point)
    }
    this.points = normalizeHistory(this.points, timestamp)
    this.writeQueue = this.writeQueue
      .then(() => this.persist())
      .catch((error: unknown) => this.logger.warn('无法保存 24 小时本机历史', error))
    return this.get()
  }

  get(): HistoryState {
    return {
      status: 'ready',
      rangeHours: 24,
      points: structuredClone(this.points),
      lastUpdatedAt: this.points.at(-1)?.timestamp ?? null
    }
  }

  async flush(): Promise<void> {
    await this.writeQueue
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.historyPath), { recursive: true })
    const temporaryPath = `${this.historyPath}.tmp`
    await writeFile(
      temporaryPath,
      `${JSON.stringify({ points: this.points }, null, 2)}\n`,
      'utf8'
    )
    await rename(temporaryPath, this.historyPath)
  }
}

export function createHistoryPoint(snapshot: AppSnapshot, timestamp: number): HistoryPoint {
  const credible = (kind: 'fiveHour' | 'weekly'): number | null => {
    const quota = snapshot.quota.windows.find((window) => window.kind === kind)
    return quota && !quota.stale ? quota.remainingPercent : null
  }
  return {
    timestamp,
    fiveHourRemaining: credible('fiveHour'),
    weeklyRemaining: credible('weekly'),
    nodeScore: snapshot.node.benchmark?.score ?? null,
    downBps: Math.max(0, snapshot.traffic.downBps),
    upBps: Math.max(0, snapshot.traffic.upBps)
  }
}

function normalizeHistory(points: HistoryPoint[], now: number): HistoryPoint[] {
  const cutoff = now - RETENTION_MS
  const byMinute = new Map<number, HistoryPoint>()
  for (const point of points) {
    if (point.timestamp < cutoff || point.timestamp > now + 60_000) continue
    byMinute.set(Math.floor(point.timestamp / 60_000), point)
  }
  return [...byMinute.values()]
    .sort((a, b) => a.timestamp - b.timestamp)
    .slice(-MAX_POINTS)
}
