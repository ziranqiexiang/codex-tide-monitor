import { app, ipcMain, shell } from 'electron'
import { IPC } from '../shared/ipc'
import { manualConnectionSchema, scanModeSchema, windowModeSchema } from '../shared/schemas'
import type { AppSettings, QuotaState, ScanMode, WindowMode } from '../shared/types'
import type { SnapshotStore } from './appState'
import type { AppLogger } from './services/logger'
import type { SettingsStore } from './services/settingsStore'
import type { WindowManager } from './services/windowManager'
import { exportDiagnosticReport } from './services/diagnosticReport'

export interface IpcRouterDependencies {
  snapshots: SnapshotStore
  settings: SettingsStore
  windows: WindowManager
  logger: AppLogger
  startScan: (mode: ScanMode) => Promise<{ accepted: boolean; reason?: string }>
  cancelScan: () => Promise<void>
  refreshQuota: () => Promise<QuotaState>
  onSettingsChanged?: (settings: AppSettings) => void | Promise<void>
  refreshTiboBriefing: () => Promise<void>
}

export function registerIpcRouter(dependencies: IpcRouterDependencies): () => void {
  const { snapshots, settings, windows, logger } = dependencies

  ipcMain.handle(IPC.snapshotGet, () => snapshots.get())
  ipcMain.handle(IPC.quotaRefresh, () => dependencies.refreshQuota())
  ipcMain.handle(IPC.settingsUpdate, async (_event, patch: Partial<AppSettings>) => {
    const previous = settings.get()
    const next = await settings.update(patch)
    if (patch.autoStart !== undefined && patch.autoStart !== previous.autoStart) {
      const result = await settings.applyAutoStart()
      if (!result.applied) {
        await settings.update({ autoStart: previous.autoStart })
        await settings.applyAutoStart()
        throw new Error('Windows 开机自启设置未能生效。')
      }
    }
    windows.updateSettings(next)
    snapshots.setSettings(next)
    await dependencies.onSettingsChanged?.(next)
    return next
  })
  ipcMain.handle(IPC.connectionSave, async (_event, rawInput: unknown) => {
    const input = manualConnectionSchema.parse(rawInput)
    if (input.secret !== null) {
      await settings.setManualControllerSecret(input.secret.trim() || null)
    }
    const next = await settings.update({
      controllerUrl: input.controllerUrl,
      selectorName: input.selectorName
    })
    windows.updateSettings(next)
    snapshots.setSettings(next)
    await dependencies.onSettingsChanged?.(next)
    return next
  })
  ipcMain.handle(IPC.scanStart, (_event, rawMode: unknown) => {
    const mode = scanModeSchema.parse(rawMode) as ScanMode
    return dependencies.startScan(mode)
  })
  ipcMain.handle(IPC.scanCancel, () => dependencies.cancelScan())
  ipcMain.handle(IPC.windowSetMode, async (_event, rawMode: unknown) => {
    const mode = windowModeSchema.parse(rawMode) as WindowMode
    windows.setMode(mode, true)
  })
  ipcMain.on(
    IPC.windowMove,
    (_event, payload: { screenX?: unknown; screenY?: unknown; offsetX?: unknown; offsetY?: unknown }) => {
      const values = [payload.screenX, payload.screenY, payload.offsetX, payload.offsetY]
      if (!values.every((value) => typeof value === 'number' && Number.isFinite(value))) return
      windows.moveWindow(
        payload.screenX as number,
        payload.screenY as number,
        payload.offsetX as number,
        payload.offsetY as number
      )
    }
  )
  ipcMain.handle(IPC.windowFinishDrag, () => windows.finishDrag())
  ipcMain.handle(IPC.windowToggleAlwaysOnTop, async () => {
    const alwaysOnTop = !settings.get().alwaysOnTop
    const next = await settings.update({ alwaysOnTop })
    windows.updateSettings(next)
    snapshots.setSettings(next)
    return alwaysOnTop
  })
  ipcMain.handle(IPC.deepScanAcknowledge, async () => {
    const next = await settings.update({ deepScanAcknowledged: true })
    snapshots.setSettings(next)
  })
  ipcMain.handle(IPC.diagnosticExport, () => exportDiagnosticReport(snapshots.get()))
  ipcMain.handle(IPC.tiboRefresh, () => dependencies.refreshTiboBriefing())
  ipcMain.handle(IPC.externalOpen, async (_event, rawUrl: unknown) => {
    if (typeof rawUrl !== 'string' || !isAllowedExternalUrl(rawUrl)) {
      logger.warn('拦截非允许的外部链接请求')
      throw new Error('该链接不在允许列表中。')
    }
    await shell.openExternal(rawUrl)
  })
  ipcMain.handle(IPC.appQuit, () => {
    ;(app as Electron.App & { isQuitting?: boolean }).isQuitting = true
    app.quit()
  })

  const broadcast = (snapshot: ReturnType<SnapshotStore['get']>): void => {
    const target = windows.getWindow()
    if (target && !target.isDestroyed()) target.webContents.send(IPC.snapshotUpdated, snapshot)
  }
  snapshots.on('changed', broadcast)

  return () => {
    snapshots.removeListener('changed', broadcast)
    for (const channel of [
      IPC.snapshotGet,
      IPC.quotaRefresh,
      IPC.settingsUpdate,
      IPC.connectionSave,
      IPC.scanStart,
      IPC.scanCancel,
      IPC.windowSetMode,
      IPC.windowFinishDrag,
      IPC.windowToggleAlwaysOnTop,
      IPC.deepScanAcknowledge,
      IPC.diagnosticExport,
      IPC.tiboRefresh,
      IPC.externalOpen,
      IPC.appQuit
    ]) {
      ipcMain.removeHandler(channel)
    }
    ipcMain.removeAllListeners(IPC.windowMove)
  }
}

function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)
    return (
      url.protocol === 'https:' &&
      [
        'developers.openai.com',
        'openai.com',
        'chatgpt.com',
        'github.com',
        'wiki.metacubex.one',
        'x.com',
        'docs.x.com',
        'open-meteo.com'
      ].includes(url.hostname)
    )
  } catch {
    return false
  }
}
