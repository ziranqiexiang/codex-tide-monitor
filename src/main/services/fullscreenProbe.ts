import { EventEmitter } from 'node:events'
import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { app } from 'electron'
import { join } from 'node:path'
import type { AppLogger } from './logger'

export class FullscreenProbe extends EventEmitter {
  private process: ChildProcess | null = null

  constructor(private readonly logger: AppLogger) {
    super()
  }

  start(excludedPid: number): void {
    if (process.platform !== 'win32' || this.process) return
    const executablePath = app.isPackaged
      ? join(process.resourcesPath, 'native', 'ForegroundWindowProbe.exe')
      : join(app.getAppPath(), 'native', 'ForegroundWindowProbe.exe')

    try {
      this.process = spawn(executablePath, ['--exclude-pid', String(excludedPid)], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      if (!this.process.stdout || !this.process.stderr) {
        throw new Error('全屏检测助手的输出管道不可用。')
      }
      const lines = createInterface({ input: this.process.stdout })
      lines.on('line', (line) => {
        try {
          const payload = JSON.parse(line) as { fullScreen?: unknown }
          if (typeof payload.fullScreen === 'boolean') {
            this.emit('changed', payload.fullScreen)
          }
        } catch {
          this.logger.warn('忽略无效的全屏检测数据')
        }
      })
      this.process.stderr.on('data', (data) => this.logger.warn('全屏检测助手提示', String(data)))
      this.process.once('exit', (code) => {
        if (code !== 0 && code !== null) this.logger.warn('全屏检测助手已退出', { code })
        this.process = null
      })
      this.process.once('error', (error) => {
        this.logger.warn('无法启动全屏检测助手，仍可手动切换置顶', error)
        this.process = null
      })
    } catch (error) {
      this.logger.warn('无法启动全屏检测助手，仍可手动切换置顶', error)
    }
  }

  stop(): void {
    this.process?.kill()
    this.process = null
  }
}
