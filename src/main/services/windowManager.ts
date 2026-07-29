import {
  app,
  BrowserWindow,
  Menu,
  nativeImage,
  screen,
  shell,
  Tray,
  type MenuItemConstructorOptions,
  type Rectangle
} from 'electron'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AppSettings, WindowMode } from '../../shared/types'
import { clampWindowToWorkArea, snapWindowToNearbyEdge } from '../../shared/windowGeometry'
import type { AppLogger } from './logger'

const currentDirectory = dirname(fileURLToPath(import.meta.url))

const MODE_SIZES: Record<WindowMode, { width: number; height: number }> = {
  orb: { width: 112, height: 112 },
  panel: { width: 450, height: 450 },
  edge: { width: 16, height: 84 }
}
const PANEL_WITH_BRIEFING_HEIGHT = 512

export interface WindowManagerActions {
  onModeChanged: (mode: WindowMode, persist: boolean) => void
  onPositionChanged: (position: { x: number; y: number; displayId: string }) => void
  onAlwaysOnTopChanged: (enabled: boolean) => void
  onScan: () => void
  onRefreshQuota: () => void
  onOpenSettings: () => void
  onQuit: () => void
}

export class WindowManager {
  private window: BrowserWindow | null = null
  private tray: Tray | null = null
  private mode: WindowMode
  private alwaysOnTop: boolean
  private autoHidden = false
  private modeBeforeAutoHide: WindowMode = 'orb'

  constructor(
    private settings: AppSettings,
    private readonly logger: AppLogger,
    private readonly actions: WindowManagerActions
  ) {
    this.mode = settings.windowMode
    this.alwaysOnTop = settings.alwaysOnTop
  }

  create(): BrowserWindow {
    const initialSize = this.sizeForMode(this.mode)
    this.window = new BrowserWindow({
      ...initialSize,
      ...this.initialPosition(initialSize),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      alwaysOnTop: this.alwaysOnTop,
      skipTaskbar: true,
      show: false,
      hasShadow: false,
      webPreferences: {
        preload: join(currentDirectory, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true
      }
    })

    this.applyAlwaysOnTop(false)
    this.window.setContentProtection(false)
    this.window.once('ready-to-show', () => {
      this.window?.showInactive()
      this.reinforceAlwaysOnTop()
    })
    this.window.on('show', () => this.reinforceAlwaysOnTop())
    this.window.on('focus', () => this.reinforceAlwaysOnTop())
    this.window.on('close', (event) => {
      if (!(app as Electron.App & { isQuitting?: boolean }).isQuitting) {
        event.preventDefault()
        this.setMode('edge', true)
      }
    })
    this.window.webContents.setWindowOpenHandler(({ url }) => {
      if (this.isAllowedExternalUrl(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    this.window.webContents.on('will-navigate', (event, url) => {
      const rendererUrl = process.env.ELECTRON_RENDERER_URL
      if (!rendererUrl || !url.startsWith(rendererUrl)) event.preventDefault()
    })
    this.window.webContents.on('context-menu', () => {
      const target = this.window
      if (target && !target.isDestroyed()) this.buildMenu().popup({ window: target })
    })
    this.window.webContents.on('render-process-gone', (_event, details) =>
      this.logger.error('渲染进程异常退出', { reason: details.reason, exitCode: details.exitCode })
    )
    this.window.webContents.on('preload-error', (_event, preloadPath, error) =>
      this.logger.error('预加载桥接失败', { preloadPath, error: error.message })
    )

    const rendererUrl = process.env.ELECTRON_RENDERER_URL
    if (rendererUrl) {
      void this.window.loadURL(rendererUrl)
    } else {
      void this.window.loadFile(join(currentDirectory, '../renderer/index.html'))
    }

    this.createTray()
    this.bindDisplayEvents()
    return this.window
  }

  getWindow(): BrowserWindow | null {
    return this.window
  }

  updateSettings(settings: AppSettings): void {
    const orbSizeChanged = settings.orbSize !== this.settings.orbSize
    const panelHeightChanged = settings.tiboFeedEnabled !== this.settings.tiboFeedEnabled
    this.settings = settings
    this.alwaysOnTop = settings.alwaysOnTop
    this.reinforceAlwaysOnTop()
    if (orbSizeChanged && this.mode === 'orb') {
      this.setMode('orb', false)
    }
    if (panelHeightChanged && this.mode === 'panel') {
      this.setMode('panel', false)
    }
    this.refreshTrayMenu()
  }

  setMode(mode: WindowMode, persist: boolean): void {
    if (!this.window || this.window.isDestroyed()) return
    this.mode = mode
    const previousBounds = this.window.getBounds()
    const size = this.sizeForMode(mode)
    const display = screen.getDisplayMatching(previousBounds)
    const workArea = display.workArea
    const preferRight =
      previousBounds.x + previousBounds.width / 2 >= workArea.x + workArea.width / 2
    const centeredPosition = clampWindowToWorkArea(
      {
        x: Math.round(previousBounds.x + (previousBounds.width - size.width) / 2),
        y: Math.round(previousBounds.y + (previousBounds.height - size.height) / 2),
        ...size
      },
      workArea
    )
    const x =
      mode === 'edge'
        ? preferRight
          ? workArea.x + workArea.width - size.width
          : workArea.x
        : centeredPosition.x
    const y =
      mode === 'edge'
        ? Math.max(
            workArea.y + 10,
            Math.min(previousBounds.y, workArea.y + workArea.height - size.height - 10)
          )
        : centeredPosition.y
    this.window.setBounds({ x, y, ...size }, mode !== 'edge')
    this.window.showInactive()
    this.reinforceAlwaysOnTop()
    this.actions.onModeChanged(mode, persist)
    this.refreshTrayMenu()
  }

  moveWindow(screenX: number, screenY: number, offsetX: number, offsetY: number): void {
    if (!this.window) return
    const size = this.window.getBounds()
    const display = screen.getDisplayNearestPoint({ x: screenX, y: screenY })
    const workArea = display.workArea
    const x = Math.max(workArea.x, Math.min(Math.round(screenX - offsetX), workArea.x + workArea.width - size.width))
    const y = Math.max(workArea.y, Math.min(Math.round(screenY - offsetY), workArea.y + workArea.height - size.height))
    this.window.setPosition(x, y, false)
  }

  finishDrag(): void {
    if (!this.window) return
    const bounds = this.window.getBounds()
    const display = screen.getDisplayMatching(bounds)
    const workArea = display.workArea
    const { x, y } = snapWindowToNearbyEdge(bounds, workArea)
    this.window.setPosition(x, y, true)
    this.actions.onPositionChanged({ x, y, displayId: String(display.id) })
  }

  toggleAlwaysOnTop(): boolean {
    this.setAlwaysOnTop(!this.alwaysOnTop)
    return this.alwaysOnTop
  }

  setAlwaysOnTop(enabled: boolean): void {
    this.alwaysOnTop = enabled
    this.reinforceAlwaysOnTop()
    this.refreshTrayMenu()
  }

  isAlwaysOnTop(): boolean {
    return this.alwaysOnTop
  }

  handleFullscreenChanged(fullScreen: boolean): void {
    if (!this.alwaysOnTop) return
    if (fullScreen && this.mode !== 'edge') {
      this.modeBeforeAutoHide = this.mode
      this.autoHidden = true
      this.setMode('edge', false)
    } else if (!fullScreen && this.autoHidden) {
      this.autoHidden = false
      this.setMode(this.modeBeforeAutoHide === 'panel' ? 'orb' : this.modeBeforeAutoHide, false)
    }
  }

  showOrb(): void {
    this.autoHidden = false
    this.setMode('orb', true)
  }

  destroy(): void {
    this.tray?.destroy()
    this.tray = null
    this.window?.destroy()
    this.window = null
  }

  private createTray(): void {
    const iconPath = app.isPackaged
      ? join(process.resourcesPath, 'icon.png')
      : join(app.getAppPath(), 'build', 'icon.png')
    const icon = nativeImage.createFromPath(iconPath).resize({ width: 20, height: 20 })
    this.tray = new Tray(icon)
    this.tray.setToolTip('Codex 余量监控')
    this.tray.on('click', () => this.showOrb())
    this.refreshTrayMenu()
  }

  private refreshTrayMenu(): void {
    this.tray?.setContextMenu(this.buildMenu())
  }

  private buildMenu(): Menu {
    const template: MenuItemConstructorOptions[] = [
      { label: '恢复悬浮球', click: () => this.showOrb() },
      { label: '展开面板', click: () => this.setMode('panel', true) },
      { label: '贴边隐藏', click: () => this.setMode('edge', true) },
      { label: '刷新 Codex 额度', click: () => this.actions.onRefreshQuota() },
      { label: '设置', click: () => this.actions.onOpenSettings() },
      { type: 'separator' },
      { label: '寻找更好节点', click: () => this.actions.onScan() },
      {
        label: '窗口置顶',
        type: 'checkbox',
        checked: this.alwaysOnTop,
        click: () => this.actions.onAlwaysOnTopChanged(!this.alwaysOnTop)
      },
      { type: 'separator' },
      { label: '退出', click: () => this.actions.onQuit() }
    ]
    return Menu.buildFromTemplate(template)
  }

  private sizeForMode(mode: WindowMode): { width: number; height: number } {
    if (mode === 'orb') return { width: this.settings.orbSize + 16, height: this.settings.orbSize + 16 }
    if (mode === 'panel') {
      return {
        width: MODE_SIZES.panel.width,
        height: this.settings.tiboFeedEnabled
          ? PANEL_WITH_BRIEFING_HEIGHT
          : MODE_SIZES.panel.height
      }
    }
    return MODE_SIZES[mode]
  }

  private applyAlwaysOnTop(raiseWindow: boolean): void {
    const target = this.window
    if (!target || target.isDestroyed()) return
    if (this.alwaysOnTop) {
      target.setAlwaysOnTop(true, 'screen-saver')
      if (raiseWindow && target.isVisible()) target.moveTop()
    } else {
      target.setAlwaysOnTop(false)
    }
  }

  private reinforceAlwaysOnTop(): void {
    this.applyAlwaysOnTop(true)
    const target = this.window
    setTimeout(() => {
      if (this.window !== target || !target || target.isDestroyed()) return
      this.applyAlwaysOnTop(true)
    }, 120)
  }

  private initialPosition(size: { width: number; height: number }): { x: number; y: number } {
    const saved = this.settings.lastWindowBounds
    if (saved) {
      const display = screen.getAllDisplays().find((item) => String(item.id) === saved.displayId)
      if (display) return this.clampPosition(saved.x, saved.y, size, display.workArea)
    }
    const workArea = screen.getPrimaryDisplay().workArea
    return {
      x: workArea.x + workArea.width - size.width - 16,
      y: workArea.y + Math.round((workArea.height - size.height) / 2)
    }
  }

  private clampPosition(
    x: number,
    y: number,
    size: { width: number; height: number },
    workArea: Rectangle
  ): { x: number; y: number } {
    return clampWindowToWorkArea({ x, y, ...size }, workArea)
  }

  private bindDisplayEvents(): void {
    const clamp = (): void => {
      if (!this.window) return
      const bounds = this.window.getBounds()
      const display = screen.getDisplayMatching(bounds)
      const position = this.clampPosition(bounds.x, bounds.y, bounds, display.workArea)
      this.window.setPosition(position.x, position.y)
    }
    screen.on('display-added', clamp)
    screen.on('display-removed', clamp)
    screen.on('display-metrics-changed', clamp)
  }

  private isAllowedExternalUrl(urlText: string): boolean {
    try {
      const url = new URL(urlText)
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
}
