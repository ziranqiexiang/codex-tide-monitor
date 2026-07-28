import { app, safeStorage } from 'electron'
import { execFile } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { settingsPatchSchema } from '../../shared/schemas'
import type { AppSettings } from '../../shared/types'
import {
  AUTO_START_ENTRY_NAME,
  resolveAutoStartExecutable
} from './autoStart'
import type { AppLogger } from './logger'

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  windowMode: 'orb',
  alwaysOnTop: true,
  autoStart: true,
  reduceMotion: false,
  orbSize: 96,
  sloshIntensityPercent: 100,
  sloshSettleMs: 1_350,
  energySpeedPercent: 100,
  glowIntensityPercent: 100,
  weatherEnabled: false,
  weatherCity: '',
  tiboFeedEnabled: false,
  quotaWarningPercent: 25,
  quotaCriticalPercent: 10,
  nodeWarningScore: 80,
  nodeCriticalScore: 60,
  controllerUrl: null,
  selectorName: null,
  probeEndpoints: {
    chatgpt: 'https://chatgpt.com/cdn-cgi/trace',
    latency: 'https://www.gstatic.com/generate_204',
    download: 'https://speed.cloudflare.com/__down?bytes=262144',
    upload: 'https://speed.cloudflare.com/__up'
  },
  deepScanAcknowledged: false,
  lastWindowBounds: null
}

export class SettingsStore {
  private readonly settingsPath: string
  private readonly secretPath: string
  private settings: AppSettings = structuredClone(DEFAULT_SETTINGS)

  constructor(
    userDataPath: string,
    private readonly logger: AppLogger
  ) {
    this.settingsPath = join(userDataPath, 'settings.json')
    this.secretPath = join(userDataPath, 'controller-secret.bin')
  }

  async load(): Promise<AppSettings> {
    try {
      const parsed = JSON.parse(await readFile(this.settingsPath, 'utf8')) as unknown
      const patch = settingsPatchSchema.parse(parsed) as Partial<AppSettings>
      this.settings = this.mergePatch(structuredClone(DEFAULT_SETTINGS), patch)
      this.ensureThresholdOrder(this.settings)
    } catch (error) {
      this.logger.warn('设置文件不存在或无效，使用安全默认值', error)
      this.settings = structuredClone(DEFAULT_SETTINGS)
    }
    return this.get()
  }

  get(): AppSettings {
    return structuredClone(this.settings)
  }

  async update(patchInput: unknown): Promise<AppSettings> {
    const patch = settingsPatchSchema.parse(patchInput) as Partial<AppSettings>
    const next = this.mergePatch(this.settings, patch)
    this.ensureThresholdOrder(next)
    this.settings = next
    await this.persist()
    return this.get()
  }

  async setManualControllerSecret(secret: string | null): Promise<void> {
    if (!secret) {
      await mkdir(dirname(this.secretPath), { recursive: true })
      await writeFile(this.secretPath, '', 'utf8')
      return
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Windows 安全存储当前不可用，控制密钥不会以明文保存。')
    }
    await mkdir(dirname(this.secretPath), { recursive: true })
    await writeFile(this.secretPath, safeStorage.encryptString(secret))
  }

  async getManualControllerSecret(): Promise<string | null> {
    try {
      if (!safeStorage.isEncryptionAvailable()) return null
      const encrypted = await readFile(this.secretPath)
      if (encrypted.length === 0) return null
      return safeStorage.decryptString(encrypted)
    } catch {
      return null
    }
  }

  async applyAutoStart(): Promise<{ applied: boolean; enabled: boolean }> {
    if (!app.isPackaged) {
      return { applied: true, enabled: this.settings.autoStart }
    }
    const autoStartPath = resolveAutoStartExecutable(
      process.execPath,
      process.env.PORTABLE_EXECUTABLE_FILE,
      await this.readParentExecutable(),
      tmpdir()
    )
    const entry = {
      name: AUTO_START_ENTRY_NAME,
      path: autoStartPath,
      args: ['--autostart']
    }

    try {
      if (process.platform === 'win32') {
        if (this.settings.autoStart) {
          await this.runNativeHelper([
            '--set-login-item',
            AUTO_START_ENTRY_NAME,
            autoStartPath
          ])
        } else {
          await this.runNativeHelper(['--delete-login-item', AUTO_START_ENTRY_NAME])
        }
      } else {
        app.setLoginItemSettings({ ...entry, openAtLogin: this.settings.autoStart })
      }
    } catch {
      this.logger.warn('开机自启设置失败')
      return { applied: false, enabled: !this.settings.autoStart }
    }
    this.logger.info(
      `开机自启已${this.settings.autoStart ? '启用' : '关闭'}（${
        autoStartPath === process.execPath ? '当前程序路径' : '便携版启动器'
      }）`
    )
    return { applied: true, enabled: this.settings.autoStart }
  }

  private async readParentExecutable(): Promise<string | undefined> {
    if (process.platform !== 'win32' || process.ppid <= 0) return undefined
    try {
      return (
        await this.runNativeHelper(['--process-path', String(process.ppid)])
      ).trim()
    } catch {
      return undefined
    }
  }

  private runNativeHelper(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(
        this.nativeHelperPath(),
        args,
        {
          encoding: 'utf8',
          timeout: 8_000,
          windowsHide: true,
          maxBuffer: 16 * 1_024
        },
        (error, stdout) => {
          if (error) reject(error)
          else resolve(stdout)
        }
      )
    })
  }

  private nativeHelperPath(): string {
    return app.isPackaged
      ? join(process.resourcesPath, 'native', 'ForegroundWindowProbe.exe')
      : join(app.getAppPath(), 'native', 'ForegroundWindowProbe.exe')
  }

  private mergePatch(current: AppSettings, patch: Partial<AppSettings>): AppSettings {
    return {
      ...current,
      ...patch,
      probeEndpoints: patch.probeEndpoints
        ? { ...current.probeEndpoints, ...patch.probeEndpoints }
        : current.probeEndpoints,
      lastWindowBounds:
        patch.lastWindowBounds === undefined ? current.lastWindowBounds : patch.lastWindowBounds
    }
  }

  private ensureThresholdOrder(settings: AppSettings): void {
    if (settings.quotaCriticalPercent >= settings.quotaWarningPercent) {
      throw new Error('额度严重阈值必须低于警告阈值。')
    }
    if (settings.nodeCriticalScore >= settings.nodeWarningScore) {
      throw new Error('节点严重阈值必须低于警告阈值。')
    }
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.settingsPath), { recursive: true })
    const temporaryPath = `${this.settingsPath}.tmp`
    await writeFile(temporaryPath, `${JSON.stringify(this.settings, null, 2)}\n`, 'utf8')
    await rename(temporaryPath, this.settingsPath)
  }
}
