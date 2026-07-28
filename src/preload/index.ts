import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/ipc'
import type {
  AppSettings,
  AppSnapshot,
  CodexMonitorApi,
  ManualConnectionInput,
  QuotaState,
  ScanMode,
  WindowMode
} from '../shared/types'

const api: CodexMonitorApi = {
  getSnapshot: () => ipcRenderer.invoke(IPC.snapshotGet) as Promise<AppSnapshot>,
  subscribeSnapshot: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: AppSnapshot): void => listener(snapshot)
    ipcRenderer.on(IPC.snapshotUpdated, handler)
    return () => ipcRenderer.removeListener(IPC.snapshotUpdated, handler)
  },
  subscribeOpenSettings: (listener) => {
    const handler = (): void => listener()
    ipcRenderer.on(IPC.settingsOpenRequested, handler)
    return () => ipcRenderer.removeListener(IPC.settingsOpenRequested, handler)
  },
  refreshQuota: () => ipcRenderer.invoke(IPC.quotaRefresh) as Promise<QuotaState>,
  updateSettings: (patch: Partial<AppSettings>) => ipcRenderer.invoke(IPC.settingsUpdate, patch) as Promise<AppSettings>,
  saveManualConnection: (input: ManualConnectionInput) =>
    ipcRenderer.invoke(IPC.connectionSave, input) as Promise<AppSettings>,
  startScan: (mode: ScanMode) =>
    ipcRenderer.invoke(IPC.scanStart, mode) as Promise<{ accepted: boolean; reason?: string }>,
  cancelScan: () => ipcRenderer.invoke(IPC.scanCancel) as Promise<void>,
  setWindowMode: (mode: WindowMode) => ipcRenderer.invoke(IPC.windowSetMode, mode) as Promise<void>,
  moveWindow: (screenX: number, screenY: number, offsetX: number, offsetY: number) =>
    ipcRenderer.send(IPC.windowMove, { screenX, screenY, offsetX, offsetY }),
  finishWindowDrag: () => ipcRenderer.invoke(IPC.windowFinishDrag) as Promise<void>,
  toggleAlwaysOnTop: () => ipcRenderer.invoke(IPC.windowToggleAlwaysOnTop) as Promise<boolean>,
  acknowledgeDeepScan: () => ipcRenderer.invoke(IPC.deepScanAcknowledge) as Promise<void>,
  exportDiagnostics: () => ipcRenderer.invoke(IPC.diagnosticExport),
  refreshTiboBriefing: () => ipcRenderer.invoke(IPC.tiboRefresh) as Promise<void>,
  openExternal: (url: string) => ipcRenderer.invoke(IPC.externalOpen, url) as Promise<void>,
  quit: () => ipcRenderer.invoke(IPC.appQuit) as Promise<void>
}

contextBridge.exposeInMainWorld('codexMonitor', api)
