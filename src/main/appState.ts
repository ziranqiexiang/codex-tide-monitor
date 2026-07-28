import { EventEmitter } from 'node:events'
import type {
  AppSettings,
  AppSnapshot,
  HistoryState,
  NodeHealth,
  QuotaState,
  ScanProgress,
  SwitchResult,
  TrafficSample,
  TiboBriefingState,
  WeatherState,
  WindowMode
} from '../shared/types'

const RECENT_NODE_GRACE_MS = 5 * 60_000

export function preserveRecentNode(
  previous: NodeHealth,
  incoming: NodeHealth,
  now = Date.now()
): NodeHealth {
  if (incoming.status !== 'unavailable' || !previous.currentNode) return incoming
  const lastReliableAt = previous.benchmark?.measuredAt ?? previous.lastProbeAt
  if (lastReliableAt === null || now - lastReliableAt > RECENT_NODE_GRACE_MS) return incoming
  return {
    ...incoming,
    status: 'stale',
    mode: previous.mode,
    selector: previous.selector,
    currentNode: previous.currentNode,
    candidateCount: previous.candidateCount,
    benchmark: previous.benchmark,
    error: incoming.error ?? '正在重新连接 Clash 控制器'
  }
}

export function createInitialSnapshot(settings: AppSettings, appVersion: string): AppSnapshot {
  return {
    quota: {
      status: 'connecting',
      windows: [],
      planType: null,
      resetCreditsAvailable: null,
      lastUpdatedAt: null,
      error: null
    },
    traffic: {
      upBps: 0,
      downBps: 0,
      upTotalBytes: 0,
      downTotalBytes: 0,
      sampledAt: Date.now()
    },
    node: {
      status: 'connecting',
      state: 'unavailable',
      mode: null,
      selector: null,
      currentNode: null,
      candidateCount: 0,
      benchmark: null,
      lastProbeAt: null,
      error: null
    },
    scan: {
      mode: 'preview',
      phase: 'idle',
      completed: 0,
      total: 0,
      message: '等待测速',
      candidates: [],
      startedAt: null
    },
    lastSwitch: null,
    history: {
      status: 'ready',
      rangeHours: 24,
      points: [],
      lastUpdatedAt: null
    },
    weather: {
      status: 'unavailable',
      enabled: settings.weatherEnabled,
      locationName: null,
      temperatureC: null,
      apparentTemperatureC: null,
      weatherCode: null,
      windKph: null,
      isDay: null,
      observedAt: null,
      error: settings.weatherEnabled ? '请填写城市后启用天气。' : null
    },
    tiboBriefing: {
      status: 'unavailable',
      enabled: settings.tiboFeedEnabled,
      credentialConfigured: false,
      posts: [],
      unreadCount: 0,
      lastCheckedAt: null,
      error: settings.tiboFeedEnabled ? '等待免费公开订阅源首次更新。' : null
    },
    settings,
    windowMode: settings.windowMode,
    appVersion
  }
}

export class SnapshotStore extends EventEmitter {
  constructor(private snapshot: AppSnapshot) {
    super()
  }

  get(): AppSnapshot {
    return structuredClone(this.snapshot)
  }

  setQuota(quota: QuotaState): void {
    this.patch({ quota })
  }

  setTraffic(traffic: TrafficSample): void {
    this.patch({ traffic })
  }

  setNode(node: NodeHealth): void {
    this.patch({ node: preserveRecentNode(this.snapshot.node, node) })
  }

  setScan(scan: ScanProgress): void {
    this.patch({ scan })
  }

  setSwitch(lastSwitch: SwitchResult | null): void {
    this.patch({ lastSwitch })
  }

  setHistory(history: HistoryState): void {
    this.patch({ history })
  }

  setWeather(weather: WeatherState): void {
    this.patch({ weather })
  }

  setTiboBriefing(tiboBriefing: TiboBriefingState): void {
    this.patch({ tiboBriefing })
  }

  setSettings(settings: AppSettings): void {
    this.patch({ settings, windowMode: settings.windowMode })
  }

  setWindowMode(windowMode: WindowMode): void {
    this.patch({ windowMode })
  }

  private patch(patch: Partial<AppSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    this.emit('changed', this.get())
  }
}
