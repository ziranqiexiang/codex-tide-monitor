import {
  Activity,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CircleHelp,
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  EyeOff,
  FileDown,
  Gauge,
  Network,
  Moon,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Settings as SettingsIcon,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Sun,
  X,
  Zap
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AppSettings,
  AppSnapshot,
  QuotaWindow,
  ScanCandidate,
  ScanMode,
  ServiceStatus,
  ThemeMode,
  WindowMode
} from '../../shared/types'
import {
  TideCore,
  weatherVisualKind,
  type WeatherVisualKind
} from './components/TideCore'
import { useWindowDrag } from './use-window-drag'
import {
  formatBytes,
  formatExactDateTime,
  formatRate,
  formatRelativeTime,
  formatReset,
  nodeTone,
  quotaByKind,
  quotaTone,
  scanPhaseLabel
} from './view-model'

type VisualVariant = 'aurora' | 'abyss' | 'sunrise' | 'paper'

const variants: Array<{ id: VisualVariant; label: string; hint: string }> = [
  { id: 'aurora', label: '极光潮汐', hint: '青蓝流光' },
  { id: 'abyss', label: '深海微光', hint: '沉静深蓝' },
  { id: 'sunrise', label: '晨曦熔金', hint: '暖色水光' },
  { id: 'paper', label: '雾白折光', hint: '克制轻盈' }
]

function readVisualVariant(): VisualVariant {
  const saved = window.localStorage.getItem('codex-monitor-visual-variant')
  return variants.some((variant) => variant.id === saved) ? (saved as VisualVariant) : 'aurora'
}

function isScanning(snapshot: AppSnapshot): boolean {
  return ['coarse', 'deep', 'verifying'].includes(snapshot.scan.phase)
}

function formatPlanType(planType: string | null): string {
  return (planType ?? 'Codex PLUS').replace(/\bplus\b/giu, 'PLUS')
}

function mergeSettings(snapshot: AppSnapshot, settings: AppSettings): AppSnapshot {
  return { ...snapshot, settings }
}

export default function App(): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [riskOpen, setRiskOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const [quotaRefreshing, setQuotaRefreshing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [visualVariant, setVisualVariant] = useState<VisualVariant>(readVisualVariant)
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    let active = true
    const unsubscribe = window.codexMonitor.subscribeSnapshot((nextSnapshot) => {
      if (active) {
        setSnapshot(nextSnapshot)
        setLoadError(null)
      }
    })

    void window.codexMonitor
      .getSnapshot()
      .then((initialSnapshot) => {
        if (active) setSnapshot(initialSnapshot)
      })
      .catch(() => {
        if (active) setLoadError('暂时无法读取本机监控状态，请稍后重试。')
      })

    return () => {
      active = false
      unsubscribe()
      if (clickTimer.current) clearTimeout(clickTimer.current)
    }
  }, [])

  useEffect(() => {
    return window.codexMonitor.subscribeOpenSettings(() => {
      setAdvancedOpen(false)
      setHistoryOpen(false)
      setDiagnosticsOpen(false)
      setSettingsOpen(true)
    })
  }, [])

  useEffect(() => {
    if (!snapshot) return
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = (): void => {
      const effective =
        snapshot.settings.theme === 'system'
          ? media.matches
            ? 'dark'
            : 'light'
          : snapshot.settings.theme
      root.dataset.theme = effective
      root.dataset.motion = snapshot.settings.reduceMotion ? 'reduced' : 'full'
      root.dataset.variant = visualVariant
      root.style.setProperty(
        '--slosh-intensity',
        String(snapshot.settings.sloshIntensityPercent / 100)
      )
      root.style.setProperty('--slosh-settle-ms', String(snapshot.settings.sloshSettleMs))
      const energyRatio = snapshot.settings.energySpeedPercent / 100
      root.style.setProperty('--energy-flow-duration', `${4.2 / energyRatio}s`)
      root.style.setProperty('--energy-flow-weekly-duration', `${5.6 / energyRatio}s`)
      root.style.setProperty('--energy-comet-duration', `${3.1 / energyRatio}s`)
      root.style.setProperty('--energy-comet-weekly-duration', `${4.4 / energyRatio}s`)
      root.style.setProperty(
        '--glow-intensity',
        String(snapshot.settings.glowIntensityPercent / 100)
      )
      root.style.setProperty(
        '--ring-glow-tight',
        `${Math.max(0, snapshot.settings.glowIntensityPercent * 0.012)}px`
      )
      root.style.setProperty(
        '--ring-glow-wide',
        `${Math.max(0, snapshot.settings.glowIntensityPercent * 0.04)}px`
      )
    }
    applyTheme()
    media.addEventListener('change', applyTheme)
    return () => media.removeEventListener('change', applyTheme)
  }, [snapshot, visualVariant])

  useEffect(() => {
    const root = document.documentElement
    const reflectVisibility = (): void => {
      root.dataset.visibility = document.hidden ? 'hidden' : 'visible'
    }
    reflectVisibility()
    document.addEventListener('visibilitychange', reflectVisibility)
    return () => document.removeEventListener('visibilitychange', reflectVisibility)
  }, [])

  const showNotice = useCallback((message: string) => {
    setNotice(message)
    window.setTimeout(() => setNotice(null), 3_200)
  }, [])

  const refreshQuota = useCallback(async () => {
    if (quotaRefreshing) return
    setQuotaRefreshing(true)
    try {
      const quota = await window.codexMonitor.refreshQuota()
      setSnapshot((current) => (current ? { ...current, quota } : current))
      showNotice(
        quota.status === 'ready'
          ? 'Codex 额度已刷新。'
          : quota.error ?? '额度服务暂时没有返回完整数据。'
      )
    } catch {
      showNotice('额度刷新失败，请稍后再试。')
    } finally {
      setQuotaRefreshing(false)
    }
  }, [quotaRefreshing, showNotice])

  const changeMode = useCallback(
    async (mode: WindowMode) => {
      if (!snapshot || mode === snapshot.windowMode) return
      setSnapshot({ ...snapshot, windowMode: mode, settings: { ...snapshot.settings, windowMode: mode } })
      try {
        await window.codexMonitor.setWindowMode(mode)
      } catch {
        showNotice('窗口状态切换失败，请再试一次。')
      }
    },
    [showNotice, snapshot]
  )

  const requestScan = useCallback(async (mode: ScanMode = 'switch') => {
    if (!snapshot || isScanning(snapshot)) return
    if (mode === 'switch' && !snapshot.settings.deepScanAcknowledged) {
      setRiskOpen(true)
      if (snapshot.windowMode !== 'panel') void changeMode('panel')
      return
    }
    try {
      const result = await window.codexMonitor.startScan(mode)
      if (!result.accepted) showNotice(result.reason ?? '当前无法开始测速。')
    } catch {
      showNotice('未能启动节点测速，请确认 Clash Verge Rev 正在运行。')
    }
  }, [changeMode, showNotice, snapshot])

  const confirmRiskAndScan = useCallback(async () => {
    if (!snapshot) return
    try {
      await window.codexMonitor.acknowledgeDeepScan()
      setSnapshot(
        mergeSettings(snapshot, { ...snapshot.settings, deepScanAcknowledged: true })
      )
      setRiskOpen(false)
      const result = await window.codexMonitor.startScan('switch')
      if (!result.accepted) showNotice(result.reason ?? '当前无法开始测速。')
    } catch {
      showNotice('确认未保存，测速尚未开始。')
    }
  }, [showNotice, snapshot])

  const updateSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      if (!snapshot) return
      const previous = snapshot.settings
      setSnapshot(mergeSettings(snapshot, { ...previous, ...patch }))
      try {
        const saved = await window.codexMonitor.updateSettings(patch)
        setSnapshot((current) => (current ? mergeSettings(current, saved) : current))
      } catch {
        setSnapshot((current) => (current ? mergeSettings(current, previous) : current))
        showNotice('设置未保存，请稍后重试。')
      }
    },
    [showNotice, snapshot]
  )

  const updateVisualVariant = (variant: VisualVariant): void => {
    setVisualVariant(variant)
    window.localStorage.setItem('codex-monitor-visual-variant', variant)
  }

  const openSettings = useCallback(() => {
    if (!snapshot) return
    setSettingsOpen(true)
    if (snapshot.windowMode !== 'panel') void changeMode('panel')
  }, [changeMode, snapshot])

  if (loadError && !snapshot) {
    return (
      <main className="load-state" role="alert">
        <span className="load-state__orb" aria-hidden="true" />
        <strong>潮汐信号中断</strong>
        <p>{loadError}</p>
        <button type="button" onClick={() => window.location.reload()}>
          重新连接
        </button>
      </main>
    )
  }

  if (!snapshot) {
    return (
      <main className="load-state" aria-live="polite">
        <span className="load-state__orb is-loading" aria-hidden="true" />
        <strong>正在连接本机服务…</strong>
      </main>
    )
  }

  const common = {
    snapshot,
    onModeChange: changeMode,
    onScan: requestScan,
    onCancelScan: () => void window.codexMonitor.cancelScan(),
    onOpenSettings: openSettings,
    onOpenHistory: () => {
      setAdvancedOpen(false)
      setDiagnosticsOpen(false)
      setHistoryOpen(true)
      if (snapshot.windowMode !== 'panel') void changeMode('panel')
    },
    onOpenDiagnostics: () => {
      setAdvancedOpen(false)
      setHistoryOpen(false)
      setDiagnosticsOpen(true)
      if (snapshot.windowMode !== 'panel') void changeMode('panel')
    },
    onRefreshQuota: refreshQuota,
    quotaRefreshing
  }

  return (
    <main
      className={`app-shell app-shell--${snapshot.windowMode}`}
      data-window-mode={snapshot.windowMode}
      data-variant={visualVariant}
    >
      {snapshot.windowMode === 'orb' && (
        <OrbView
          {...common}
          clickTimer={clickTimer}
        />
      )}
      {snapshot.windowMode === 'panel' && (
        <PanelView
          {...common}
          advancedOpen={advancedOpen}
          onAdvancedChange={() => {
            setHistoryOpen(false)
            setDiagnosticsOpen(false)
            setAdvancedOpen((open) => !open)
          }}
        />
      )}
      {snapshot.windowMode === 'edge' && (
        <EdgeView snapshot={snapshot} onRestore={() => void changeMode('orb')} />
      )}

      {settingsOpen && (
        <SettingsDrawer
          snapshot={snapshot}
          visualVariant={visualVariant}
          onVisualVariantChange={updateVisualVariant}
          onUpdate={updateSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {historyOpen && snapshot.windowMode === 'panel' && (
        <HistoryDrawer snapshot={snapshot} onClose={() => setHistoryOpen(false)} />
      )}
      {diagnosticsOpen && snapshot.windowMode === 'panel' && (
        <DiagnosticDrawer snapshot={snapshot} onClose={() => setDiagnosticsOpen(false)} />
      )}
      {riskOpen && (
        <RiskDialog
          onCancel={() => setRiskOpen(false)}
          onConfirm={() => void confirmRiskAndScan()}
        />
      )}
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </main>
  )
}

interface SharedViewProps {
  snapshot: AppSnapshot
  onModeChange: (mode: WindowMode) => Promise<void>
  onScan: (mode?: ScanMode) => Promise<void>
  onCancelScan: () => void
  onOpenSettings: () => void
  onOpenHistory: () => void
  onOpenDiagnostics: () => void
  onRefreshQuota: () => Promise<void>
  quotaRefreshing: boolean
}

function OrbView({
  snapshot,
  onModeChange,
  onScan,
  onCancelScan,
  onOpenSettings,
  clickTimer
}: SharedViewProps & {
  clickTimer: React.MutableRefObject<ReturnType<typeof setTimeout> | null>
}): React.JSX.Element {
  const { dragHandlers, consumeDragClick } = useWindowDrag()
  const scanning = isScanning(snapshot)
  const progress =
    snapshot.scan.total > 0 ? Math.round((snapshot.scan.completed / snapshot.scan.total) * 100) : 0

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>): void => {
    if (consumeDragClick()) return
    if (event.detail !== 1) {
      if (clickTimer.current) clearTimeout(clickTimer.current)
      return
    }
    clickTimer.current = setTimeout(() => {
      void onModeChange('panel')
    }, 260)
  }

  const handleDoubleClick = (): void => {
    if (consumeDragClick()) return
    if (clickTimer.current) clearTimeout(clickTimer.current)
    void onScan('switch')
  }

  return (
    <section className="orb-view" aria-label="Codex 余量悬浮球">
      <button
        className="orb-button"
        type="button"
        style={{ '--orb-size': `${snapshot.settings.orbSize}px` } as React.CSSProperties}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        aria-label={
          scanning
            ? `节点测速进行中，${progress}%`
            : 'Codex 余量悬浮球。单击展开，双击测试并切换到更好的节点，拖动可移动。'
        }
        {...dragHandlers}
      >
        <TideCore snapshot={snapshot} compact />
        {scanning && (
          <span className="orb-progress" aria-hidden="true" style={{ '--scan-progress': `${progress}%` } as React.CSSProperties}>
            {progress}
          </span>
        )}
      </button>
      <div className="orb-quick-actions">
        {scanning ? (
          <button type="button" onClick={onCancelScan} aria-label="取消节点测速">
            <Square size={13} />
          </button>
        ) : (
          <button type="button" onClick={() => void onModeChange('edge')} aria-label="收为贴边光条">
            <EyeOff size={13} />
          </button>
        )}
        <button type="button" onClick={onOpenSettings} aria-label="打开设置">
          <SettingsIcon size={13} />
        </button>
      </div>
    </section>
  )
}

function EdgeView({
  snapshot,
  onRestore
}: {
  snapshot: AppSnapshot
  onRestore: () => void
}): React.JSX.Element {
  const tone = nodeTone(snapshot.node, snapshot.settings)
  return (
    <button
      className={`edge-strip node-tone--${tone}`}
      type="button"
      onClick={onRestore}
      aria-label="Codex 余量监控已收起，单击恢复悬浮球"
    >
      <span className="edge-strip__light" aria-hidden="true" />
      <span className="edge-strip__label">Codex</span>
    </button>
  )
}

function PanelView({
  snapshot,
  onModeChange,
  onScan,
  onCancelScan,
  onOpenSettings,
  onOpenHistory,
  onOpenDiagnostics,
  onRefreshQuota,
  quotaRefreshing,
  advancedOpen,
  onAdvancedChange
}: SharedViewProps & {
  advancedOpen: boolean
  onAdvancedChange: () => void
}): React.JSX.Element {
  const { dragHandlers } = useWindowDrag()
  const fiveHour = quotaByKind(snapshot.quota.windows, 'fiveHour')
  const weekly = quotaByKind(snapshot.quota.windows, 'weekly')
  const scanning = isScanning(snapshot)
  const score = snapshot.node.benchmark?.score
  const healthTone = nodeTone(snapshot.node, snapshot.settings)

  return (
    <section className="panel" aria-label="Codex 余量监控面板">
      <header className="panel__header" {...dragHandlers}>
        <div className="brand">
          <span className="brand__mark" aria-hidden="true">
            <Zap size={14} />
          </span>
          <span>
            <strong>Codex 潮汐</strong>
            <small>非 OpenAI 官方产品 · v{snapshot.appVersion}</small>
          </span>
        </div>
        <div className="panel__window-actions">
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => void onModeChange('edge')}
            aria-label="收为贴边光条"
          >
            <EyeOff size={16} />
          </button>
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => void onModeChange('orb')}
            aria-label="收为悬浮球"
          >
            <X size={17} />
          </button>
        </div>
      </header>

      <div className="panel__hero">
        <TideCore snapshot={snapshot} />
        <div className="panel__hero-copy">
          <div className="panel__plan-row">
            <span>
              <h1>{formatPlanType(snapshot.quota.planType)}</h1>
              <div className="panel__meta">
                <span className="quota-update">
                  <p>
                    {snapshot.quota.lastUpdatedAt
                      ? `更新 ${formatExactDateTime(snapshot.quota.lastUpdatedAt)}`
                      : '等待额度数据'}
                  </p>
                  <button
                    className="quota-refresh-button"
                    type="button"
                    disabled={quotaRefreshing}
                    onClick={() => void onRefreshQuota()}
                    aria-label="手动刷新 Codex 额度"
                    title="从官方 Codex App Server 重新读取"
                  >
                    <RefreshCw className={quotaRefreshing ? 'spin' : ''} size={13} />
                  </button>
                </span>
                <WeatherChip snapshot={snapshot} />
                <span
                  className={`quota-reset-credits${
                    snapshot.quota.resetCreditsAvailable === null ? ' is-unavailable' : ''
                  }`}
                  title="由官方 Codex App Server 返回，不进行估算"
                >
                  <RotateCcw size={12} />
                  {snapshot.quota.resetCreditsAvailable === null
                    ? '剩余重置：官方未提供'
                    : `剩余重置 ${snapshot.quota.resetCreditsAvailable} 次`}
                </span>
              </div>
            </span>
            <StatusBadge status={snapshot.quota.status} />
          </div>
          <div className="quota-grid quota-grid--hero" aria-label="额度窗口">
            <QuotaCard quota={fiveHour} fallbackLabel="5小时额度" snapshot={snapshot} />
            <QuotaCard quota={weekly} fallbackLabel="每周额度" snapshot={snapshot} />
          </div>
          {snapshot.quota.status === 'unavailable' && (
            <button
              type="button"
              className="text-button"
              onClick={() =>
                void window.codexMonitor.openExternal(
                  'https://developers.openai.com/codex/app-server'
                )
              }
            >
              <CircleHelp size={14} />
              查看连接帮助
            </button>
          )}
        </div>
      </div>

      <div className="network-card">
        <div className="network-card__head">
          <div>
            <span className={`health-dot node-tone--${healthTone}`} aria-hidden="true" />
            <span className="eyebrow">
              {snapshot.node.status === 'stale' ? '最近节点 · 正在重连' : '当前节点'}
            </span>
            <strong>{snapshot.node.currentNode ?? '等待 Clash Verge Rev'}</strong>
          </div>
          <div className={`health-score node-tone--${healthTone}`}>
            <Gauge size={17} />
            <span>{score === undefined || score === null ? '—' : Math.round(score)}</span>
            <small>健康分</small>
          </div>
        </div>

        <div className="traffic-grid" aria-label="实时网络速率">
          <TrafficMetric
            icon={<ArrowDown size={16} />}
            label="实时下载"
            rate={formatRate(snapshot.traffic.downBps)}
            total={formatBytes(snapshot.traffic.downTotalBytes)}
            tone="down"
          />
          <TrafficMetric
            icon={<ArrowUp size={16} />}
            label="实时上传"
            rate={formatRate(snapshot.traffic.upBps)}
            total={formatBytes(snapshot.traffic.upTotalBytes)}
            tone="up"
          />
        </div>

        <div className="benchmark-row">
          <span>延迟 <strong>{snapshot.node.benchmark?.latencyMs ?? '—'} ms</strong></span>
          <span>抖动 <strong>{snapshot.node.benchmark?.jitterMs ?? '—'} ms</strong></span>
          <span>最近测速 <strong>{formatRelativeTime(snapshot.node.benchmark?.measuredAt ?? null)}</strong></span>
        </div>
      </div>

      {scanning ? (
        <ScanPanel snapshot={snapshot} onCancel={onCancelScan} />
      ) : (
        <div className="scan-actions" aria-label="节点测速操作">
          <button
            className="scan-button scan-button--preview"
            type="button"
            onClick={() => void onScan('preview')}
          >
            <Gauge size={17} />
            <span>
              <strong>仅测速排名</strong>
              <small>保证不切换节点</small>
            </span>
          </button>
          <button
            className="scan-button scan-button--switch"
            type="button"
            onClick={() => void onScan('switch')}
          >
            <Play size={17} fill="currentColor" />
            <span>
              <strong>测速并切换</strong>
              <small>失败自动回滚</small>
            </span>
          </button>
        </div>
      )}

      {snapshot.tiboBriefing.enabled && <TiboTicker snapshot={snapshot} />}

      <div className="panel__bottom-bar">
        <button
          className="advanced-toggle"
          type="button"
          aria-expanded={advancedOpen}
          aria-label="高级详情"
          onClick={onAdvancedChange}
        >
          <SlidersHorizontal size={18} />
          高级
          <ChevronDown className={advancedOpen ? 'is-open' : ''} size={18} />
        </button>
        <footer className="panel__footer">
          <button type="button" onClick={onOpenDiagnostics} title="查看四项服务连接状态">
            <ShieldCheck size={18} />
            诊断
          </button>
          <button type="button" onClick={onOpenHistory}>
            <Activity size={19} />
            24h
          </button>
          <button type="button" onClick={onOpenSettings}>
            <SettingsIcon size={18} />
            设置
          </button>
        </footer>
      </div>

      {advancedOpen && <AdvancedDetails snapshot={snapshot} onClose={onAdvancedChange} />}
    </section>
  )
}

function StatusBadge({ status }: { status: AppSnapshot['quota']['status'] }): React.JSX.Element {
  const labels = {
    connecting: '正在连接',
    ready: '实时',
    stale: '缓存数据',
    unavailable: '未连接'
  }
  return <span className={`status-badge status-badge--${status}`}>{labels[status]}</span>
}

function WeatherChip({ snapshot }: { snapshot: AppSnapshot }): React.JSX.Element | null {
  const { weather } = snapshot
  if (!weather.enabled) return null
  const kind = weatherVisualKind(snapshot)
  const WeatherIcon = weatherIcon(kind)
  const label =
    weather.status === 'ready' && weather.temperatureC !== null
      ? `${Math.round(weather.temperatureC)}°`
      : weather.status === 'connecting'
        ? '天气…'
        : '天气不可用'
  return (
    <button
      type="button"
      className={`weather-chip weather-chip--${weather.status} weather-chip--${kind}`}
      onClick={() => void window.codexMonitor.openExternal('https://open-meteo.com/')}
      title={
        weather.status === 'ready'
          ? `${weather.locationName ?? ''} · 体感 ${Math.round(weather.apparentTemperatureC ?? weather.temperatureC ?? 0)}° · 风速 ${Math.round(weather.windKph ?? 0)} km/h · Open-Meteo`
          : weather.error ?? '等待天气数据'
      }
    >
      <WeatherIcon size={16} strokeWidth={2.1} />
      <strong>{label}</strong>
    </button>
  )
}

function weatherIcon(kind: WeatherVisualKind): typeof CloudSun {
  return {
    'clear-day': Sun,
    'clear-night': Moon,
    cloud: Cloud,
    fog: CloudFog,
    rain: CloudRain,
    snow: CloudSnow,
    storm: CloudLightning,
    none: CloudSun
  }[kind]
}

function TiboTicker({ snapshot }: { snapshot: AppSnapshot }): React.JSX.Element {
  const posts = snapshot.tiboBriefing.posts.slice(0, 4)
  const postIds = posts.map((post) => post.id).join('|')
  const [activeIndex, setActiveIndex] = useState(0)

  useEffect(() => {
    setActiveIndex(0)
  }, [postIds])

  useEffect(() => {
    if (snapshot.settings.reduceMotion || posts.length < 2) return
    const timer = window.setInterval(() => {
      setActiveIndex((current) => (current + 1) % posts.length)
    }, 6_500)
    return () => window.clearInterval(timer)
  }, [posts.length, snapshot.settings.reduceMotion])

  const post = posts[activeIndex % Math.max(1, posts.length)]
  if (!post) {
    return (
      <section className="briefing-ticker briefing-ticker--empty" role="status">
        <span className="briefing-ticker__avatar">
          <Radio size={16} />
        </span>
        <span className="briefing-ticker__copy">
          <strong>Tibo 动态</strong>
          <span>
            {snapshot.tiboBriefing.status === 'connecting'
              ? '正在检查公开订阅源…'
              : snapshot.tiboBriefing.error ?? '等待 @thsottiaux 的新动态'}
          </span>
        </span>
        <button
          className="briefing-ticker__refresh"
          type="button"
          aria-label="刷新 Tibo 动态"
          onClick={() => void window.codexMonitor.refreshTiboBriefing()}
        >
          <RefreshCw
            className={snapshot.tiboBriefing.status === 'connecting' ? 'spin' : undefined}
            size={15}
          />
        </button>
      </section>
    )
  }
  return (
    <section
      className={`briefing-ticker briefing-ticker--${post.priority}`}
      aria-label="Tibo 动态简报"
    >
      <button
        className="briefing-ticker__content"
        type="button"
        title={`${post.summary}\n${post.excerpt}`}
        onClick={() => void window.codexMonitor.openExternal(post.url)}
      >
        <span className="briefing-ticker__avatar">
          <Radio size={16} />
        </span>
        <span className="briefing-ticker__copy">
          <span className="briefing-ticker__meta">
            <strong>{post.priority === 'reset' ? 'RESET 中文重点' : 'Tibo 中文简报'}</strong>
            <small>@thsottiaux · {formatRelativeTime(post.createdAt)}</small>
          </span>
          <span className="briefing-ticker__summary">{post.summary}</span>
        </span>
      </button>
      <span className="briefing-ticker__side">
        <button
          className="briefing-ticker__refresh"
          type="button"
          aria-label="刷新 Tibo 动态"
          onClick={() => void window.codexMonitor.refreshTiboBriefing()}
        >
          <RefreshCw
            className={snapshot.tiboBriefing.status === 'connecting' ? 'spin' : undefined}
            size={15}
          />
        </button>
        {posts.length > 1 && (
          <span className="briefing-ticker__pager" aria-label={`第 ${activeIndex + 1} 条，共 ${posts.length} 条`}>
            {posts.map((item, index) => (
              <i
                key={item.id}
                className={`${index === activeIndex ? 'is-active' : ''}${item.priority === 'reset' ? ' is-reset' : ''}`}
              />
            ))}
          </span>
        )}
      </span>
    </section>
  )
}

function QuotaCard({
  quota,
  fallbackLabel,
  snapshot
}: {
  quota: QuotaWindow | null
  fallbackLabel: string
  snapshot: AppSnapshot
}): React.JSX.Element {
  const remaining = quota?.remainingPercent ?? null
  const tone = quotaTone(remaining, snapshot.settings)
  const label = quota?.label ?? fallbackLabel
  const unavailableLabel = '暂缺'
  const statusText = quota?.stale
    ? '等待官方刷新'
    : quota === null
      ? '官方暂未返回'
      : formatReset(quota.resetsAt)
  return (
    <article className={`quota-card tone--${tone}${quota?.stale ? ' is-stale' : ''}`}>
      <span className="quota-card__label">{label}</span>
      <strong className={remaining === null ? 'is-unavailable' : undefined}>
        {remaining === null ? unavailableLabel : Math.round(remaining)}
        {remaining !== null && <small>%</small>}
      </strong>
      <div
        className={`quota-card__track${remaining === null ? ' is-unavailable' : ''}`}
        role="progressbar"
        aria-label={`${label}剩余`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={remaining === null ? undefined : Math.round(remaining)}
        aria-valuetext={
          remaining === null ? `${label}${statusText}` : `${Math.round(remaining)}%`
        }
      >
        <span style={{ width: `${remaining ?? 0}%` }} />
      </div>
      <small className="quota-card__reset">{statusText}</small>
    </article>
  )
}

function TrafficMetric({
  icon,
  label,
  rate,
  total,
  tone
}: {
  icon: React.ReactNode
  label: string
  rate: string
  total: string
  tone: 'up' | 'down'
}): React.JSX.Element {
  return (
    <div className={`traffic-metric traffic-metric--${tone}`}>
      <span className="traffic-metric__icon" aria-hidden="true">
        {icon}
      </span>
      <span>
        <small>{label}</small>
        <strong>{rate}</strong>
        <em>累计 {total}</em>
      </span>
    </div>
  )
}

function ScanPanel({
  snapshot,
  onCancel
}: {
  snapshot: AppSnapshot
  onCancel: () => void
}): React.JSX.Element {
  const progress =
    snapshot.scan.total > 0
      ? Math.min(100, Math.round((snapshot.scan.completed / snapshot.scan.total) * 100))
      : 0
  return (
    <section className="scan-panel" aria-live="polite" aria-label="节点测速进度">
      <div className="scan-panel__head">
        <span>
          <RotateCcw className="spin" size={17} />
          <strong>
            {snapshot.scan.mode === 'preview' ? '安全预览 · ' : '择优切换 · '}
            {scanPhaseLabel(snapshot.scan.phase)}
          </strong>
        </span>
        <button type="button" onClick={onCancel}>
          取消
        </button>
      </div>
      <p>{snapshot.scan.message}</p>
      <div
        className="scan-panel__track"
        role="progressbar"
        aria-valuenow={progress}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span style={{ width: `${progress}%` }} />
      </div>
      <small>
        {snapshot.scan.completed} / {snapshot.scan.total} · {progress}%
      </small>
    </section>
  )
}

function AdvancedDetails({
  snapshot,
  onClose
}: {
  snapshot: AppSnapshot
  onClose: () => void
}): React.JSX.Element {
  const candidates = [...snapshot.scan.candidates].sort((a, b) => b.score - a.score).slice(0, 5)
  return (
    <section className="advanced-details">
      <header>
        <h2>候选节点排名</h2>
        <button type="button" onClick={onClose} aria-label="关闭高级详情">
          <X size={15} />
        </button>
      </header>
      {candidates.length > 0 ? (
        <ol className="candidate-list">
          {candidates.map((candidate) => (
            <CandidateRow key={candidate.name} candidate={candidate} />
          ))}
        </ol>
      ) : (
        <p className="empty-state">完成一次节点测速后，这里会显示排名与关键指标。</p>
      )}

      <div className="connection-details">
        <span>
          <small>控制器</small>
          <strong>{snapshot.settings.controllerUrl ?? '自动发现'}</strong>
        </span>
        <span>
          <small>选择器</small>
          <strong>{snapshot.node.selector ?? snapshot.settings.selectorName ?? '自动发现'}</strong>
        </span>
      </div>

      {snapshot.lastSwitch && (
        <div className={`switch-result${snapshot.lastSwitch.rolledBack ? ' is-warning' : ''}`}>
          <Network size={16} />
          <span>
            <strong>
              {snapshot.lastSwitch.switched
                ? `已切换到 ${snapshot.lastSwitch.targetNode ?? '新节点'}`
                : snapshot.lastSwitch.mode === 'preview'
                  ? `建议 ${snapshot.lastSwitch.targetNode ?? '暂无可用节点'}（未切换）`
                : '保持当前节点'}
            </strong>
            <small>{snapshot.lastSwitch.reason}</small>
          </span>
        </div>
      )}

      {snapshot.tiboBriefing.enabled && (
        <section className="briefing-list" aria-label="Tibo 动态简报">
          <header>
            <span>
              <i className="briefing-list__avatar" aria-hidden="true">
                <Radio size={15} />
              </i>
              <span>
                <strong>Tibo 动态</strong>
                <small>@thsottiaux · 每 3 分钟自动更新</small>
              </span>
            </span>
            <button
              type="button"
              aria-label="立即更新 Tibo 简报"
              onClick={() => void window.codexMonitor.refreshTiboBriefing()}
            >
              <RefreshCw size={13} />
            </button>
          </header>
          {snapshot.tiboBriefing.posts.length > 0 ? (
            <ol>
              {snapshot.tiboBriefing.posts.slice(0, 4).map((post, index) => (
                <li
                  key={post.id}
                  className={`${index === 0 ? 'is-latest' : ''}${post.priority === 'reset' ? ' is-reset' : ''}`}
                >
                  <button
                    type="button"
                    onClick={() => void window.codexMonitor.openExternal(post.url)}
                  >
                    <i aria-hidden="true">{index + 1}</i>
                    <span className="briefing-list__copy">
                      <span>
                        {post.priority === 'reset' ? <b>RESET 重点</b> : index === 0 ? <b>最新</b> : null}
                        <small>{formatRelativeTime(post.createdAt)}</small>
                      </span>
                      <strong>{post.summary}</strong>
                      <em>原文：{post.excerpt}</em>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p>{snapshot.tiboBriefing.error ?? '尚无新动态。'}</p>
          )}
        </section>
      )}
    </section>
  )
}

interface DiagnosticItem {
  id: string
  title: string
  source: string
  status: ServiceStatus
  enabled: boolean
  checkedAt: number | null
  error: string | null
  icon: React.ReactNode
}

function DiagnosticDrawer({
  snapshot,
  onClose
}: {
  snapshot: AppSnapshot
  onClose: () => void
}): React.JSX.Element {
  const items: DiagnosticItem[] = [
    {
      id: 'quota',
      title: 'Codex 额度',
      source: 'Codex App Server',
      status: snapshot.quota.status,
      enabled: true,
      checkedAt: snapshot.quota.lastUpdatedAt,
      error: snapshot.quota.error,
      icon: <Zap size={17} />
    },
    {
      id: 'clash',
      title: 'Clash 节点',
      source: 'Mihomo 本机控制器',
      status: snapshot.node.status,
      enabled: true,
      checkedAt: snapshot.node.lastProbeAt,
      error: snapshot.node.error,
      icon: <Network size={17} />
    },
    {
      id: 'weather',
      title: '天气',
      source: 'Open-Meteo',
      status: snapshot.weather.status,
      enabled: snapshot.weather.enabled,
      checkedAt: snapshot.weather.observedAt,
      error: snapshot.weather.error,
      icon: <CloudSun size={17} />
    },
    {
      id: 'tibo',
      title: 'Tibo 简报',
      source: 'nitter.net → nt.vern.cc',
      status: snapshot.tiboBriefing.status,
      enabled: snapshot.tiboBriefing.enabled,
      checkedAt: snapshot.tiboBriefing.lastCheckedAt,
      error: snapshot.tiboBriefing.error,
      icon: <Radio size={17} />
    }
  ]

  return (
    <section
      className="advanced-details diagnostic-drawer"
      role="dialog"
      aria-label="状态诊断中心"
    >
      <header>
        <span>
          <span className="eyebrow">状态诊断中心</span>
          <h2>四项服务一眼排查</h2>
        </span>
        <button type="button" onClick={onClose} aria-label="关闭状态诊断中心">
          <X size={15} />
        </button>
      </header>

      <div className="diagnostic-summary">
        <ShieldCheck size={18} />
        <span>
          <strong>v{snapshot.appVersion} · 数据优先在本机处理</strong>
          <small>绿色代表实时可用；灰色暂停不算故障。</small>
        </span>
      </div>

      <div className="diagnostic-grid">
        {items.map((item) => {
          const effectiveStatus = item.enabled ? item.status : 'unavailable'
          const label = item.enabled ? diagnosticStatusLabel(item.status) : '已暂停'
          return (
            <article
              key={item.id}
              className={`diagnostic-service diagnostic-service--${effectiveStatus}${item.enabled ? '' : ' is-paused'}`}
            >
              <header>
                <span className="diagnostic-service__icon" aria-hidden="true">
                  {item.icon}
                </span>
                <span>
                  <strong>{item.title}</strong>
                  <small>{item.source}</small>
                </span>
                <b>{label}</b>
              </header>
              <dl>
                <div>
                  <dt>最近成功</dt>
                  <dd>{item.checkedAt ? formatRelativeTime(item.checkedAt) : '尚无记录'}</dd>
                </div>
                <div>
                  <dt>说明</dt>
                  <dd>{item.enabled ? item.error ?? '连接与数据更新正常' : '已在设置中关闭'}</dd>
                </div>
              </dl>
            </article>
          )
        })}
      </div>
    </section>
  )
}

function diagnosticStatusLabel(status: ServiceStatus): string {
  const labels: Record<ServiceStatus, string> = {
    connecting: '连接中',
    ready: '正常',
    stale: '缓存',
    unavailable: '不可用'
  }
  return labels[status]
}

function HistoryDrawer({
  snapshot,
  onClose
}: {
  snapshot: AppSnapshot
  onClose: () => void
}): React.JSX.Element {
  const points = snapshot.history.points
  return (
    <section className="advanced-details history-drawer" role="dialog" aria-label="最近 24 小时历史">
      <header>
        <span>
          <span className="eyebrow">本机历史</span>
          <h2>最近 24 小时</h2>
        </span>
        <button type="button" onClick={onClose} aria-label="关闭 24 小时历史">
          <X size={15} />
        </button>
      </header>

      <HistoryChart
        title="额度剩余"
        points={points}
        yMax={100}
        series={[
          { label: '5 小时', className: 'five-hour', read: (point) => point.fiveHourRemaining },
          { label: '每周', className: 'weekly', read: (point) => point.weeklyRemaining }
        ]}
      />
      <HistoryChart
        title="节点健康分"
        points={points}
        yMax={100}
        series={[
          { label: '健康分', className: 'health', read: (point) => point.nodeScore }
        ]}
      />
      <HistoryChart
        title="实时流量"
        subtitle="对数刻度"
        points={points}
        transform={(value) => Math.log10(value + 1)}
        series={[
          { label: '下载', className: 'down', read: (point) => point.downBps },
          { label: '上传', className: 'up', read: (point) => point.upBps }
        ]}
      />
      <p className="history-note">
        每分钟记录一次，只保留本机最近 24 小时；少于 8 个样本时先继续收集。
      </p>
    </section>
  )
}

interface HistorySeries {
  label: string
  className: string
  read: (point: AppSnapshot['history']['points'][number]) => number | null
}

function HistoryChart({
  title,
  subtitle,
  points,
  yMax,
  transform = (value) => value,
  series
}: {
  title: string
  subtitle?: string
  points: AppSnapshot['history']['points']
  yMax?: number
  transform?: (value: number) => number
  series: HistorySeries[]
}): React.JSX.Element {
  const sampled = downsample(points, 72)
  const readableValues = sampled.flatMap((point) =>
    series.flatMap((item) => {
      const value = item.read(point)
      return value === null ? [] : [transform(value)]
    })
  )
  const enoughPoints = sampled.length >= 8 && readableValues.length >= 8
  const upperBound = yMax ?? Math.max(1, ...readableValues)
  const start = sampled[0]?.timestamp
  const end = sampled.at(-1)?.timestamp

  return (
    <article className="history-chart">
      <header>
        <span>
          <strong>{title}</strong>
          {subtitle && <small>{subtitle}</small>}
        </span>
        <div className="history-chart__legend">
          {series.map((item) => (
            <span key={item.className} className={`series--${item.className}`}>
              <i />
              {item.label}
            </span>
          ))}
        </div>
      </header>
      {enoughPoints ? (
        <>
          <svg viewBox="0 0 300 62" preserveAspectRatio="none" aria-hidden="true">
            <path className="history-chart__grid" d="M0 16 H300 M0 31 H300 M0 46 H300" />
            {series.map((item) => (
              <path
                key={item.className}
                className={`history-chart__line series--${item.className}`}
                d={historyPath(sampled, item.read, transform, upperBound)}
              />
            ))}
          </svg>
          <div className="history-chart__axis">
            <span>{start ? formatHistoryTime(start) : ''}</span>
            <span>{end ? formatHistoryTime(end) : ''}</span>
          </div>
        </>
      ) : (
        <div className="history-chart__collecting">
          <Activity size={16} />
          正在收集 · {sampled.length}/8 个样本
        </div>
      )}
    </article>
  )
}

function downsample<T>(items: T[], maximum: number): T[] {
  if (items.length <= maximum) return items
  const stride = (items.length - 1) / (maximum - 1)
  return Array.from({ length: maximum }, (_, index) => items[Math.round(index * stride)]).filter(
    (item): item is T => item !== undefined
  )
}

function historyPath(
  points: AppSnapshot['history']['points'],
  read: HistorySeries['read'],
  transform: (value: number) => number,
  upperBound: number
): string {
  if (points.length === 0) return ''
  const firstTime = points[0]?.timestamp ?? 0
  const lastTime = points.at(-1)?.timestamp ?? firstTime + 1
  const duration = Math.max(1, lastTime - firstTime)
  let path = ''
  let drawing = false
  for (const point of points) {
    const raw = read(point)
    if (raw === null) {
      drawing = false
      continue
    }
    const x = ((point.timestamp - firstTime) / duration) * 300
    const y = 58 - Math.max(0, Math.min(1, transform(raw) / upperBound)) * 54
    path += `${drawing ? ' L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`
    drawing = true
  }
  return path
}

function formatHistoryTime(timestamp: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit'
  }).format(timestamp)
}

function CandidateRow({ candidate }: { candidate: ScanCandidate }): React.JSX.Element {
  return (
    <li>
      <span className={`candidate-rank${candidate.eligible ? '' : ' is-muted'}`}>
        {Math.round(candidate.score)}
      </span>
      <span className="candidate-name">
        <strong>{candidate.name}</strong>
        <small>
          {candidate.latencyMs ?? '—'} ms · 可达 {Math.round(candidate.reachability * 100)}%
        </small>
      </span>
      <span className="candidate-speed">
        <strong>{candidate.downloadMbps?.toFixed(1) ?? '—'}</strong>
        <small>Mbps</small>
      </span>
    </li>
  )
}

function RiskDialog({
  onCancel,
  onConfirm
}: {
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  return (
    <div className="modal-backdrop" role="presentation">
      <section
        className="risk-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="risk-title"
        aria-describedby="risk-description"
      >
        <span className="risk-dialog__icon" aria-hidden="true">
          <Network size={23} />
        </span>
        <h2 id="risk-title">第一次择优切换前，请了解</h2>
        <p id="risk-description">
          候选复测不会改变当前节点；只有选出明显更好的合格节点后才会切换一次。新节点验证失败会立即恢复原节点，过程也可随时取消。
        </p>
        <div className="risk-dialog__facts">
          <span><ShieldCheck size={15} />不读取网页内容</span>
          <span><RotateCcw size={15} />失败自动回滚</span>
        </div>
        <div className="dialog-actions">
          <button type="button" className="secondary-button" onClick={onCancel}>
            暂不测速
          </button>
          <button type="button" className="primary-button" onClick={onConfirm}>
            我已了解，开始测速
          </button>
        </div>
      </section>
    </div>
  )
}

function SettingsDrawer({
  snapshot,
  visualVariant,
  onVisualVariantChange,
  onUpdate,
  onClose
}: {
  snapshot: AppSnapshot
  visualVariant: VisualVariant
  onVisualVariantChange: (variant: VisualVariant) => void
  onUpdate: (patch: Partial<AppSettings>) => Promise<void>
  onClose: () => void
}): React.JSX.Element {
  const [controllerUrl, setControllerUrl] = useState(snapshot.settings.controllerUrl ?? '')
  const [selectorName, setSelectorName] = useState(snapshot.settings.selectorName ?? '')
  const [controllerSecret, setControllerSecret] = useState('')
  const [weatherCity, setWeatherCity] = useState(snapshot.settings.weatherCity)
  const [connectionMessage, setConnectionMessage] = useState<string | null>(null)
  const [weatherMessage, setWeatherMessage] = useState<string | null>(null)
  const [briefingMessage, setBriefingMessage] = useState<string | null>(null)
  const [diagnosticMessage, setDiagnosticMessage] = useState<string | null>(null)

  const saveManualConnection = async (secretOverride?: string): Promise<void> => {
    try {
      await window.codexMonitor.saveManualConnection({
        controllerUrl: controllerUrl.trim() || null,
        selectorName: selectorName.trim() || null,
        secret: secretOverride ?? (controllerSecret.trim() || null)
      })
      setControllerSecret('')
      setConnectionMessage(secretOverride === '' ? '已清除控制密钥。' : '已安全保存，重启后生效。')
    } catch {
      setConnectionMessage('保存失败：控制地址须为本机 HTTP 地址。')
    }
  }

  const saveWeather = async (): Promise<void> => {
    const city = weatherCity.trim()
    if (city.length < 2) {
      setWeatherMessage('请输入至少两个字的城市名称。')
      return
    }
    await onUpdate({ weatherCity: city, weatherEnabled: true })
    setWeatherMessage('已保存，天气会在主面板中自动更新。')
  }

  const togglePublicBriefing = async (): Promise<void> => {
    try {
      const enabled = !snapshot.settings.tiboFeedEnabled
      await onUpdate({ tiboFeedEnabled: enabled })
      if (enabled) {
        await window.codexMonitor.refreshTiboBriefing()
        setBriefingMessage('已启用免费公开订阅；无需 X Developer 凭据。')
      } else {
        setBriefingMessage('已暂停公开订阅更新。')
      }
    } catch {
      setBriefingMessage('暂时无法切换公开订阅，请稍后重试。')
    }
  }

  const exportDiagnostics = async (): Promise<void> => {
    try {
      const result = await window.codexMonitor.exportDiagnostics()
      setDiagnosticMessage(result.saved ? '脱敏报告已保存。' : '已取消保存。')
    } catch {
      setDiagnosticMessage('报告生成失败，请稍后重试。')
    }
  }

  return (
    <div className="drawer-backdrop" role="presentation" onMouseDown={onClose}>
      <aside
        className="settings-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <div>
            <span className="eyebrow">偏好</span>
            <h2 id="settings-title">让潮汐更适合你</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭设置">
            <X size={18} />
          </button>
        </header>

        <div className="settings-drawer__body">
          <fieldset>
            <legend>外观主题</legend>
            <div className="segmented-control">
              {(['system', 'light', 'dark'] as ThemeMode[]).map((theme) => (
                <button
                  type="button"
                  key={theme}
                  className={snapshot.settings.theme === theme ? 'is-active' : ''}
                  onClick={() => void onUpdate({ theme })}
                >
                  {theme === 'system' ? '跟随系统' : theme === 'light' ? '明亮' : '深色'}
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend>潮汐风格</legend>
            <div className="variant-grid">
              {variants.map((variant) => (
                <button
                  type="button"
                  key={variant.id}
                  data-preview={variant.id}
                  className={visualVariant === variant.id ? 'is-active' : ''}
                  onClick={() => onVisualVariantChange(variant.id)}
                  aria-pressed={visualVariant === variant.id}
                >
                  <i aria-hidden="true" />
                  <span>
                    <strong>{variant.label}</strong>
                    <small>{variant.hint}</small>
                  </span>
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend>悬浮球大小</legend>
            <div className="segmented-control">
              {([80, 96, 112] as const).map((size) => (
                <button
                  type="button"
                  key={size}
                  className={snapshot.settings.orbSize === size ? 'is-active' : ''}
                  onClick={() => void onUpdate({ orbSize: size })}
                >
                  {size === 80 ? '小' : size === 96 ? '标准' : '大'}
                </button>
              ))}
            </div>
          </fieldset>

          <section className="threshold-card motion-lab">
            <h3>动效实验台</h3>
            <p>拖动悬浮球时可即时感受水体惯性与回稳；充能流速和光晕也会实时预览。</p>
            <RangeSetting
              label="水体惯性"
              value={snapshot.settings.sloshIntensityPercent}
              min={30}
              max={180}
              suffix="%"
              onChange={(sloshIntensityPercent) => void onUpdate({ sloshIntensityPercent })}
            />
            <RangeSetting
              label="回稳时间"
              value={snapshot.settings.sloshSettleMs}
              min={500}
              max={2400}
              suffix=" ms"
              onChange={(sloshSettleMs) => void onUpdate({ sloshSettleMs })}
            />
            <RangeSetting
              label="能量流速"
              value={snapshot.settings.energySpeedPercent}
              min={50}
              max={180}
              suffix="%"
              onChange={(energySpeedPercent) => void onUpdate({ energySpeedPercent })}
            />
            <RangeSetting
              label="光晕强度"
              value={snapshot.settings.glowIntensityPercent}
              min={0}
              max={150}
              suffix="%"
              onChange={(glowIntensityPercent) => void onUpdate({ glowIntensityPercent })}
            />
          </section>

          <fieldset className="connection-settings weather-settings">
            <legend>天气系统（可选）</legend>
            <label>
              <span>城市</span>
              <input
                type="text"
                value={weatherCity}
                placeholder="例如：成都"
                maxLength={80}
                onChange={(event) => setWeatherCity(event.currentTarget.value)}
              />
            </label>
            <div className="connection-settings__actions">
              <button type="button" onClick={() => void saveWeather()}>
                保存并启用
              </button>
              <button
                type="button"
                onClick={() => void onUpdate({ weatherEnabled: !snapshot.settings.weatherEnabled })}
              >
                {snapshot.settings.weatherEnabled ? '暂时关闭' : '启用'}
              </button>
              {weatherMessage && <small role="status">{weatherMessage}</small>}
            </div>
            <p>只发送手动填写的城市名，不读取定位；天气来自 Open-Meteo。</p>
          </fieldset>

          <fieldset className="connection-settings briefing-settings">
            <legend>@thsottiaux 免费动态简报（可选）</legend>
            <div className="connection-settings__actions">
              <button type="button" onClick={() => void togglePublicBriefing()}>
                {snapshot.settings.tiboFeedEnabled ? '暂停更新' : '免费启用'}
              </button>
              <button
                type="button"
                disabled={!snapshot.settings.tiboFeedEnabled}
                onClick={() => void window.codexMonitor.refreshTiboBriefing()}
              >
                立即更新
              </button>
              {briefingMessage && <small role="status">{briefingMessage}</small>}
            </div>
            <p>
              通过 Nitter 公开 RSS 约每 5 分钟检查一次，不需要登录 X、Developer
              Token 或付费；重置/额度消息仍在本机识别并优先置顶。公开源偶尔可能延迟或停机。
            </p>
          </fieldset>

          <fieldset className="connection-settings">
            <legend>Clash 手动连接（可选）</legend>
            <label>
              <span>控制地址</span>
              <input
                type="url"
                value={controllerUrl}
                placeholder="http://127.0.0.1:9090"
                onChange={(event) => setControllerUrl(event.currentTarget.value)}
              />
            </label>
            <label>
              <span>主选择器</span>
              <input
                type="text"
                value={selectorName}
                placeholder="留空自动发现"
                onChange={(event) => setSelectorName(event.currentTarget.value)}
              />
            </label>
            <label>
              <span>控制密钥</span>
              <input
                type="password"
                value={controllerSecret}
                placeholder="留空保留已有密钥"
                autoComplete="off"
                onChange={(event) => setControllerSecret(event.currentTarget.value)}
              />
            </label>
            <div className="connection-settings__actions">
              <button type="button" onClick={() => void saveManualConnection()}>
                安全保存
              </button>
              <button type="button" onClick={() => void saveManualConnection('')}>
                清除密钥
              </button>
              {connectionMessage && <small role="status">{connectionMessage}</small>}
            </div>
          </fieldset>

          <div className="toggle-list">
            <ToggleRow
              label="开机自动启动"
              description={
                snapshot.settings.autoStart
                  ? '已开启：登录 Windows 后自动显示悬浮球'
                  : '已关闭：只在你手动启动时运行'
              }
              checked={snapshot.settings.autoStart}
              onChange={(checked) => void onUpdate({ autoStart: checked })}
            />
            <ToggleRow
              label="始终置顶"
              description={
                snapshot.settings.alwaysOnTop
                  ? '已开启：恢复或切换形态后也会重新置顶'
                  : '已关闭：窗口可被其他应用覆盖'
              }
              checked={snapshot.settings.alwaysOnTop}
              onChange={(checked) => void onUpdate({ alwaysOnTop: checked })}
            />
            <ToggleRow
              label="减弱动画"
              description="减少水波、粒子和呼吸动效"
              checked={snapshot.settings.reduceMotion}
              onChange={(checked) => void onUpdate({ reduceMotion: checked })}
            />
          </div>

          <section className="threshold-card">
            <h3>颜色预警阈值</h3>
            <RangeSetting
              label="额度橙色"
              value={snapshot.settings.quotaWarningPercent}
              min={11}
              max={49}
              suffix="%"
              onChange={(quotaWarningPercent) => void onUpdate({ quotaWarningPercent })}
            />
            <RangeSetting
              label="额度红色"
              value={snapshot.settings.quotaCriticalPercent}
              min={1}
              max={24}
              suffix="%"
              onChange={(quotaCriticalPercent) => void onUpdate({ quotaCriticalPercent })}
            />
            <RangeSetting
              label="节点预警"
              value={snapshot.settings.nodeWarningScore}
              min={61}
              max={95}
              suffix=" 分"
              onChange={(nodeWarningScore) => void onUpdate({ nodeWarningScore })}
            />
            <RangeSetting
              label="节点严重"
              value={snapshot.settings.nodeCriticalScore}
              min={20}
              max={79}
              suffix=" 分"
              onChange={(nodeCriticalScore) => void onUpdate({ nodeCriticalScore })}
            />
          </section>

          <section className="diagnostic-card">
            <span>
              <FileDown size={17} />
              <span>
                <strong>一键脱敏诊断</strong>
                <small>不包含密钥、城市、节点原名、登录信息或完整日志。</small>
              </span>
            </span>
            <button type="button" onClick={() => void exportDiagnostics()}>
              选择位置并生成
            </button>
            {diagnosticMessage && <small role="status">{diagnosticMessage}</small>}
          </section>
        </div>
      </aside>
    </div>
  )
}

function RangeSetting({
  label,
  value,
  min,
  max,
  suffix,
  onChange
}: {
  label: string
  value: number
  min: number
  max: number
  suffix: string
  onChange: (value: number) => void
}): React.JSX.Element {
  return (
    <label className="range-setting">
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
      <strong>
        {value}
        {suffix}
      </strong>
    </label>
  )
}

function ToggleRow({
  label,
  description,
  checked,
  onChange
}: {
  label: string
  description: string
  checked: boolean
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  return (
    <label className="toggle-row">
      <span>
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <i aria-hidden="true" />
    </label>
  )
}
