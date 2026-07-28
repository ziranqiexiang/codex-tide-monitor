import { app, nativeTheme } from 'electron'
import { IPC } from '../shared/ipc'
import type {
  AppSettings,
  NodeHealth,
  QuotaState,
  ScanMode,
  ScanProgress,
  ServiceStatus,
  SwitchResult,
  TrafficSample,
  WindowMode
} from '../shared/types'
import { SnapshotStore, createInitialSnapshot } from './appState'
import { registerIpcRouter } from './ipcRouter'
import { ClashClient, type ClashClientOptions } from './providers/clashClient'
import { CodexAppServer } from './providers/codexAppServer'
import { NodeScanner } from './providers/nodeScanner'
import { FullscreenProbe } from './services/fullscreenProbe'
import { HistoryStore } from './services/historyStore'
import { AppLogger } from './services/logger'
import { SettingsStore } from './services/settingsStore'
import { TiboBriefingService } from './services/tiboBriefingService'
import { WeatherService } from './services/weatherService'
import { WindowManager } from './services/windowManager'

const HEALTHY_PROBE_INTERVAL_MS = 60_000
const DEGRADED_PROBE_INTERVAL_MS = 15_000

let disposeIpc: (() => void) | null = null
let healthTimer: NodeJS.Timeout | null = null
let historyTimer: NodeJS.Timeout | null = null
let cleanupPromise: Promise<void> | null = null

const e2eUserData = process.env.CODEX_MONITOR_E2E_USER_DATA
if (process.env.CODEX_MONITOR_E2E === '1' && e2eUserData) {
  app.setPath('userData', e2eUserData)
}

const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) {
  app.quit()
} else {
  void app.whenReady().then(bootstrap)
}

async function bootstrap(): Promise<void> {
  app.setAppUserModelId('dev.codextide.monitor')

  const logger = new AppLogger(app.getPath('userData'))
  const settingsStore = new SettingsStore(app.getPath('userData'), logger)
  const initialSettings = await settingsStore.load()
  nativeTheme.themeSource = initialSettings.theme

  const snapshots = new SnapshotStore(createInitialSnapshot(initialSettings, app.getVersion()))
  const historyStore = new HistoryStore(app.getPath('userData'), logger)
  snapshots.setHistory(await historyStore.load())
  const weather = new WeatherService(logger, (state) => snapshots.setWeather(state))
  const tiboBriefing = new TiboBriefingService(
    app.getPath('userData'),
    logger,
    (state) => snapshots.setTiboBriefing(state)
  )
  const manualControllerSecret = await settingsStore.getManualControllerSecret()
  const clashOptions: ClashClientOptions = {
    controllerUrl: initialSettings.controllerUrl
  }
  if (manualControllerSecret !== null) clashOptions.secret = manualControllerSecret
  const clash = new ClashClient(clashOptions)
  const scanner = new NodeScanner(clash)
  const codex = new CodexAppServer({
    logger: {
      info: (message) => logger.info(message),
      warn: (message) => logger.warn(message),
      error: (message) => logger.error(message)
    }
  })

  let clashStarted = false
  let scanRunning = false

  const persistMode = async (mode: WindowMode): Promise<void> => {
    try {
      const next = await settingsStore.update({ windowMode: mode })
      snapshots.setSettings(next)
    } catch (error) {
      logger.warn('无法保存窗口状态', error)
    }
  }

  const persistPosition = async (position: {
    x: number
    y: number
    displayId: string
  }): Promise<void> => {
    try {
      const next = await settingsStore.update({ lastWindowBounds: position })
      snapshots.setSettings(next)
    } catch (error) {
      logger.warn('无法保存悬浮窗位置', error)
    }
  }

  const persistAlwaysOnTop = async (enabled: boolean): Promise<void> => {
    try {
      const next = await settingsStore.update({ alwaysOnTop: enabled })
      windows.updateSettings(next)
      snapshots.setSettings(next)
    } catch (error) {
      logger.warn('无法保存窗口置顶状态', error)
      windows.setAlwaysOnTop(settingsStore.get().alwaysOnTop)
    }
  }

  const startScan = async (mode: ScanMode): Promise<{ accepted: boolean; reason?: string }> => {
    const currentSettings = settingsStore.get()
    if (mode === 'switch' && !currentSettings.deepScanAcknowledged) {
      return {
        accepted: false,
        reason: '首次择优切换前，请确认最终结果可能切换一次节点。'
      }
    }
    if (scanRunning) return { accepted: false, reason: '节点测速正在进行中。' }

    scanRunning = true
    void scanner
      .start(currentSettings, (progress) => snapshots.setScan(progress), mode)
      .then(async (result) => {
        snapshots.setSwitch(result)
        await updateNodeHealth(clash, snapshots, logger)
      })
      .catch((error: unknown) => {
        logger.error('节点扫描发生未处理错误', error)
        snapshots.setScan(failedScanProgress(error, mode))
      })
      .finally(() => {
        scanRunning = false
      })
    return { accepted: true }
  }

  const windows = new WindowManager(initialSettings, logger, {
    onModeChanged: (mode, persist) => {
      snapshots.setWindowMode(mode)
      if (persist) void persistMode(mode)
    },
    onPositionChanged: (position) => void persistPosition(position),
    onAlwaysOnTopChanged: (enabled) => void persistAlwaysOnTop(enabled),
    onScan: () => void startScan('switch'),
    onRefreshQuota: () => void codex.refreshNow(),
    onOpenSettings: () => {
      windows.setMode('panel', true)
      const target = windows.getWindow()
      if (target && !target.isDestroyed()) {
        target.webContents.send(IPC.settingsOpenRequested)
      }
    },
    onQuit: () => app.quit()
  })
  const mainWindow = windows.create()

  const fullscreen = new FullscreenProbe(logger)
  fullscreen.on('changed', (fullScreen: boolean) => windows.handleFullscreenChanged(fullScreen))
  fullscreen.start(mainWindow.webContents.getOSProcessId())
  const autoStartRepairTimer = setTimeout(() => {
    void settingsStore.applyAutoStart()
  }, 1_500)

  disposeIpc = registerIpcRouter({
    snapshots,
    settings: settingsStore,
    windows,
    logger,
    startScan,
    cancelScan: async () => {
      await scanner.cancel()
    },
    refreshQuota: () => codex.refreshNow(),
    onSettingsChanged: (next) => {
      nativeTheme.themeSource = next.theme
      void weather.configure(next)
      void tiboBriefing.configure(next)
    },
    refreshTiboBriefing: () => tiboBriefing.refresh()
  })

  codex.on('quota', (quota: QuotaState) => snapshots.setQuota(quota))
  codex.on('status', (status: ServiceStatus, error: string | null) => {
    const current = snapshots.get().quota
    if (current.status !== status || current.error !== error) {
      snapshots.setQuota({ ...current, status, error })
    }
  })
  clash.on('traffic', (traffic: TrafficSample) => snapshots.setTraffic(traffic))

  const captureHistory = (): void => {
    snapshots.setHistory(historyStore.append(snapshots.get()))
  }
  captureHistory()
  historyTimer = setInterval(captureHistory, 60_000)
  historyTimer.unref()
  weather.start(initialSettings)
  void tiboBriefing
    .start(initialSettings)
    .catch((error: unknown) => logger.warn('Tibo 简报服务尚未就绪', error))

  const scheduleHealthProbe = (delay: number): void => {
    if (healthTimer) clearTimeout(healthTimer)
    healthTimer = setTimeout(() => {
      void probeAndReschedule()
    }, delay)
    healthTimer.unref()
  }

  const probeAndReschedule = async (): Promise<void> => {
    if (!clashStarted) {
      try {
        await clash.start()
        clashStarted = true
      } catch (error) {
        snapshots.setNode(unavailableNode(error))
      }
    }
    if (clashStarted) await updateNodeHealth(clash, snapshots, logger)
    const status = snapshots.get().node.status
    scheduleHealthProbe(
      status === 'ready' ? HEALTHY_PROBE_INTERVAL_MS : DEGRADED_PROBE_INTERVAL_MS
    )
  }

  app.on('second-instance', () => windows.showOrb())
  app.on('activate', () => windows.showOrb())

  cleanupPromise = createCleanup({
    codex,
    clash,
    scanner,
    fullscreen,
    windows,
    logger,
    historyStore,
    weather,
    tiboBriefing
  })

  let cleanupComplete = false
  app.on('before-quit', (event) => {
    ;(app as Electron.App & { isQuitting?: boolean }).isQuitting = true
    if (cleanupComplete) return
    event.preventDefault()
    void cleanupPromise?.finally(() => {
      cleanupComplete = true
      app.quit()
    })
  })

  void codex.start().catch((error: unknown) => {
    logger.warn('Codex 额度服务尚未就绪', error)
  })
  void probeAndReschedule()
}

async function updateNodeHealth(
  clash: ClashClient,
  snapshots: SnapshotStore,
  logger: AppLogger
): Promise<void> {
  try {
    snapshots.setNode(await clash.getStatus())
  } catch (error) {
    logger.warn('节点健康探测失败', error)
    snapshots.setNode(unavailableNode(error))
  }
}

function unavailableNode(error: unknown): NodeHealth {
  return {
    status: 'unavailable',
    state: 'unavailable',
    mode: null,
    selector: null,
    currentNode: null,
    candidateCount: 0,
    benchmark: null,
    lastProbeAt: Date.now(),
    error: error instanceof Error ? error.message : 'Clash 节点服务不可用'
  }
}

function failedScanProgress(error: unknown, mode: ScanMode): ScanProgress {
  return {
    mode,
    phase: 'failed',
    completed: 0,
    total: 0,
    message: error instanceof Error ? error.message : '节点扫描失败',
    candidates: [],
    startedAt: null
  }
}

function createCleanup(dependencies: {
  codex: CodexAppServer
  clash: ClashClient
  scanner: NodeScanner
  fullscreen: FullscreenProbe
  windows: WindowManager
  logger: AppLogger
  historyStore: HistoryStore
  weather: WeatherService
  tiboBriefing: TiboBriefingService
}): Promise<void> {
  let started = false
  return new Promise((resolve) => {
    app.once('before-quit', () => {
      if (started) return
      started = true
      if (healthTimer) clearTimeout(healthTimer)
      if (historyTimer) clearInterval(historyTimer)
      disposeIpc?.()
      dependencies.weather.stop()
      dependencies.tiboBriefing.stop()
      dependencies.fullscreen.stop()
      void dependencies.scanner
        .cancel()
        .catch((error: unknown) => dependencies.logger.warn('退出时取消节点扫描失败', error))
        .then(() =>
          Promise.allSettled([
            dependencies.codex.stop(),
            dependencies.clash.stop(),
            dependencies.historyStore.flush()
          ])
        )
        .then(() => {
          dependencies.windows.destroy()
          resolve()
        })
    })
  })
}
