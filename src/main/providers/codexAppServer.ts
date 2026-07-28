import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { access } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import path from 'node:path'
import readline, { type Interface as ReadLineInterface } from 'node:readline'
import type { QuotaState, ServiceStatus } from '../../shared/types'
import {
  createUnavailableQuotaState,
  markQuotaReadFailure,
  mergeQuotaStates,
  parseRateLimitsPayload,
  reconcileQuotaSnapshot
} from '../../shared/quota'

export const MINIMUM_CODEX_VERSION = '0.142.2'

export interface CodexExecutableInfo {
  path: string
  version: string
}

export interface LocateCodexExecutableOptions {
  executable?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  arch?: string
}

export interface CodexAppServerLogger {
  debug?: (message: string) => void
  info?: (message: string) => void
  warn?: (message: string) => void
  error?: (message: string) => void
}

export interface CodexAppServerOptions {
  executable?: string
  logger?: CodexAppServerLogger
  requestTimeoutMs?: number
  initializeTimeoutMs?: number
  refreshIntervalMs?: number
  restartBaseDelayMs?: number
  restartMaxDelayMs?: number
  manualRetryDelayMs?: number
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timeout: NodeJS.Timeout
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWindowsAppsPath(candidate: string): boolean {
  return /[\\/]WindowsApps[\\/]/iu.test(candidate)
}

function architectureDetails(arch: string): {
  packageName: string
  rustTarget: string
} | null {
  if (arch === 'x64') {
    return {
      packageName: 'codex-win32-x64',
      rustTarget: 'x86_64-pc-windows-msvc'
    }
  }
  if (arch === 'arm64') {
    return {
      packageName: 'codex-win32-arm64',
      rustTarget: 'aarch64-pc-windows-msvc'
    }
  }
  return null
}

function uniquePaths(candidates: string[], platform: NodeJS.Platform): string[] {
  const seen = new Set<string>()
  return candidates.filter((candidate) => {
    const normalized = path.normalize(candidate.trim().replace(/^"(.*)"$/, '$1'))
    if (!normalized || isWindowsAppsPath(normalized)) return false
    const key = platform === 'win32' ? normalized.toLocaleLowerCase() : normalized
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Builds a bounded candidate list. It intentionally does not recursively scan
 * user directories or inspect Codex authentication/configuration files.
 */
export function getCodexExecutableCandidates(
  options: LocateCodexExecutableOptions = {}
): string[] {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const candidates: string[] = []

  if (options.executable) candidates.push(options.executable)
  if (env.CODEX_CLI_PATH) candidates.push(env.CODEX_CLI_PATH)

  const separator = platform === 'win32' ? ';' : ':'
  const pathEntries = (env.PATH ?? '')
    .split(separator)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)

  const executableName = platform === 'win32' ? 'codex.exe' : 'codex'
  for (const entry of pathEntries) candidates.push(path.join(entry, executableName))

  if (platform === 'win32') {
    const details = architectureDetails(arch)
    if (details) {
      const npmPrefixes = new Set<string>()
      if (env.APPDATA) npmPrefixes.add(path.join(env.APPDATA, 'npm'))
      if (env.NPM_CONFIG_PREFIX) npmPrefixes.add(env.NPM_CONFIG_PREFIX)
      for (const entry of pathEntries) {
        if (/npm$/iu.test(path.basename(entry))) npmPrefixes.add(entry)
      }

      for (const prefix of npmPrefixes) {
        const vendorTail = [
          'vendor',
          details.rustTarget,
          'bin',
          'codex.exe'
        ]
        candidates.push(
          path.join(
            prefix,
            'node_modules',
            '@openai',
            'codex',
            'node_modules',
            '@openai',
            details.packageName,
            ...vendorTail
          )
        )
        // npm may hoist the platform package beside @openai/codex.
        candidates.push(
          path.join(
            prefix,
            'node_modules',
            '@openai',
            details.packageName,
            ...vendorTail
          )
        )
        // Older packages placed the native binary directly under codex/vendor.
        candidates.push(
          path.join(
            prefix,
            'node_modules',
            '@openai',
            'codex',
            ...vendorTail
          )
        )
      }
    }
  }

  return uniquePaths(candidates, platform)
}

export function parseCodexVersion(output: string): string | null {
  const match = output.match(/(?:^|\s)v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9a-z.-]+)?(?:\s|$)/iu)
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null
}

export function compareVersions(left: string, right: string): number {
  const leftParts = left.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const rightParts = right.split('.').map((part) => Number.parseInt(part, 10) || 0)
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const delta = (leftParts[index] ?? 0) - (rightParts[index] ?? 0)
    if (delta !== 0) return delta < 0 ? -1 : 1
  }
  return 0
}

async function isFile(candidate: string): Promise<boolean> {
  try {
    await access(candidate, fsConstants.F_OK)
    return true
  } catch {
    return false
  }
}

function readExecutableVersion(executable: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      executable,
      ['--version'],
      {
        encoding: 'utf8',
        timeout: 5_000,
        windowsHide: true,
        maxBuffer: 32 * 1_024
      },
      (error, stdout, stderr) => {
        if (error) {
          resolve(null)
          return
        }
        resolve(parseCodexVersion(`${stdout}\n${stderr}`))
      }
    )
  })
}

export async function locateCodexExecutable(
  options: LocateCodexExecutableOptions = {}
): Promise<CodexExecutableInfo> {
  const candidates = getCodexExecutableCandidates(options)
  let newestUnsupported: string | null = null

  for (const candidate of candidates) {
    if (!(await isFile(candidate))) continue
    const version = await readExecutableVersion(candidate)
    if (!version) continue
    if (compareVersions(version, MINIMUM_CODEX_VERSION) >= 0) {
      return { path: candidate, version }
    }
    if (!newestUnsupported || compareVersions(version, newestUnsupported) > 0) {
      newestUnsupported = version
    }
  }

  if (newestUnsupported) {
    throw new Error(
      `Codex CLI 版本过旧（检测到 ${newestUnsupported}，最低需要 ${MINIMUM_CODEX_VERSION}）`
    )
  }
  throw new Error('未找到可启动的 Codex CLI，请安装或更新官方 Codex CLI')
}

function safeProtocolError(code: unknown): Error {
  const suffix =
    typeof code === 'number' || typeof code === 'string' ? `（代码 ${String(code)}）` : ''
  return new Error(`Codex 服务请求失败${suffix}`)
}

export class CodexAppServer extends EventEmitter {
  private readonly options: {
    executable: string | undefined
    logger: CodexAppServerLogger | undefined
    requestTimeoutMs: number
    initializeTimeoutMs: number
    refreshIntervalMs: number
    restartBaseDelayMs: number
    restartMaxDelayMs: number
    manualRetryDelayMs: number
  }

  private child: ChildProcessWithoutNullStreams | null = null
  private lineReader: ReadLineInterface | null = null
  private pending = new Map<number, PendingRequest>()
  private nextRequestId = 1
  private initialized = false
  private stopping = false
  private startPromise: Promise<void> | null = null
  private restartTimer: NodeJS.Timeout | null = null
  private refreshTimer: NodeJS.Timeout | null = null
  private manualRefreshPromise: Promise<QuotaState> | null = null
  private restartAttempts = 0
  private currentQuota: QuotaState = createUnavailableQuotaState()

  constructor(options: CodexAppServerOptions = {}) {
    super()
    this.options = {
      executable: options.executable,
      logger: options.logger,
      requestTimeoutMs: options.requestTimeoutMs ?? 8_000,
      initializeTimeoutMs: options.initializeTimeoutMs ?? 12_000,
      refreshIntervalMs: options.refreshIntervalMs ?? 60_000,
      restartBaseDelayMs: options.restartBaseDelayMs ?? 1_000,
      restartMaxDelayMs: options.restartMaxDelayMs ?? 30_000,
      manualRetryDelayMs: options.manualRetryDelayMs ?? 700
    }
  }

  override on(event: 'quota', listener: (state: QuotaState) => void): this
  override on(
    event: 'status',
    listener: (status: ServiceStatus, error: string | null) => void
  ): this
  override on(event: string | symbol, listener: (...args: any[]) => void): this {
    return super.on(event, listener)
  }

  async start(): Promise<void> {
    if (this.child && this.initialized) return
    if (this.startPromise) return this.startPromise

    this.stopping = false
    this.clearRestartTimer()
    this.startPromise = this.startInternal()
    try {
      await this.startPromise
    } finally {
      this.startPromise = null
    }
  }

  private async startInternal(): Promise<void> {
    this.emitStatus('connecting', null)
    const locateOptions: LocateCodexExecutableOptions = {}
    if (this.options.executable !== undefined) {
      locateOptions.executable = this.options.executable
    }
    const executable = await locateCodexExecutable(locateOptions).catch((error: unknown) => {
      const message =
        error instanceof Error ? error.message : '未找到可启动的 Codex CLI'
      this.emitStatus('unavailable', message)
      throw error
    })

    if (this.stopping) return

    const child = spawn(executable.path, ['app-server', '--listen', 'stdio://'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false
    })
    this.child = child
    this.initialized = false

    // Drain stderr to prevent backpressure, but never forward raw server output:
    // it may contain local paths, account information, or credentials.
    child.stderr.on('data', () => undefined)
    child.on('error', () => this.handleDisconnect(child, 'Codex 服务进程启动失败'))
    child.on('exit', () => this.handleDisconnect(child, 'Codex 服务连接已断开'))

    this.lineReader = readline.createInterface({ input: child.stdout })
    this.lineReader.on('line', (line) => this.handleLine(child, line))
    this.lineReader.on('close', () => {
      if (this.child === child && child.exitCode === null) {
        this.handleDisconnect(child, 'Codex 服务输出已关闭')
      }
    })

    try {
      await this.request(
        'initialize',
        {
          clientInfo: {
            name: 'codex_tide_monitor',
            title: 'Codex 余量监控',
            version: '0.1.0'
          }
        },
        this.options.initializeTimeoutMs
      )
      this.send({ method: 'initialized', params: {} })
      this.initialized = true
      this.restartAttempts = 0
      this.options.logger?.info?.(
        `Codex App Server 已连接（CLI ${executable.version}）`
      )
      await this.refreshInternal()
      this.startRefreshTimer()
    } catch (error) {
      this.handleDisconnect(child, 'Codex 服务初始化失败')
      throw error
    }
  }

  async refresh(): Promise<QuotaState> {
    if (!this.child || !this.initialized) {
      await this.start()
      return this.currentQuota
    }
    return this.refreshInternal()
  }

  async refreshNow(): Promise<QuotaState> {
    if (this.manualRefreshPromise) return this.manualRefreshPromise
    this.manualRefreshPromise = this.refreshNowInternal()
    try {
      return await this.manualRefreshPromise
    } finally {
      this.manualRefreshPromise = null
    }
  }

  private async refreshNowInternal(): Promise<QuotaState> {
    let state = await this.refresh()
    if (state.status === 'ready') return state

    if (state.status === 'stale') {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.options.manualRetryDelayMs)
        timer.unref()
      })
      state = await this.refresh()
      if (state.status === 'ready') return state
    }

    this.options.logger?.warn?.('手动刷新额度未恢复，正在重连 Codex App Server')
    await this.stop()
    try {
      await this.start()
      return await this.refresh()
    } catch {
      return this.currentQuota
    }
  }

  private async refreshInternal(): Promise<QuotaState> {
    try {
      const result = await this.request('account/rateLimits/read')
      const parsed = parseRateLimitsPayload(result)
      this.currentQuota = reconcileQuotaSnapshot(this.currentQuota, parsed)
      this.emit('quota', this.currentQuota)
      this.emitStatus(this.currentQuota.status, this.currentQuota.error)
      return this.currentQuota
    } catch {
      const message =
        this.currentQuota.windows.length > 0
          ? 'Codex 额度服务暂不可用，已保留最近可信数据'
          : 'Codex 未登录或额度服务暂时不可用'
      this.currentQuota = markQuotaReadFailure(
        this.currentQuota,
        message
      )
      this.emit('quota', this.currentQuota)
      this.emitStatus(this.currentQuota.status, this.currentQuota.error)
      return this.currentQuota
    }
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.clearRestartTimer()
    this.clearRefreshTimer()
    this.startPromise = null
    const child = this.child
    this.child = null
    this.initialized = false
    this.lineReader?.close()
    this.lineReader = null
    this.rejectPending(new Error('Codex 服务已停止'))

    if (child && child.exitCode === null) {
      const exited = new Promise<boolean>((resolve) => {
        child.once('exit', () => resolve(true))
        child.once('error', () => resolve(true))
        const timer = setTimeout(() => resolve(false), 1_500)
        timer.unref()
      })
      if (!child.stdin.destroyed) child.stdin.end()
      if (!(await exited) && child.exitCode === null) child.kill()
    }

    this.currentQuota = markQuotaReadFailure(this.currentQuota, 'Codex 服务已停止')
    this.emit('quota', this.currentQuota)
    this.emitStatus('unavailable', null)
  }

  private request(
    method: string,
    params?: unknown,
    timeoutMs = this.options.requestTimeoutMs
  ): Promise<unknown> {
    const id = this.nextRequestId
    this.nextRequestId += 1

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('Codex 服务请求超时'))
      }, timeoutMs)
      timeout.unref()
      this.pending.set(id, { resolve, reject, timeout })
      try {
        this.send(params === undefined ? { method, id } : { method, id, params })
      } catch (error) {
        clearTimeout(timeout)
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  private send(message: JsonRecord): void {
    if (!this.child || this.child.stdin.destroyed) {
      throw new Error('Codex 服务未连接')
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  private handleLine(child: ChildProcessWithoutNullStreams, line: string): void {
    if (this.child !== child || !line.trim()) return

    let message: JsonRecord
    try {
      const parsed: unknown = JSON.parse(line)
      if (!isRecord(parsed)) return
      message = parsed
    } catch {
      this.options.logger?.warn?.('Codex App Server 返回了无法解析的消息')
      return
    }

    if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id)
      if (pending) {
        clearTimeout(pending.timeout)
        this.pending.delete(message.id)
        if ('error' in message && isRecord(message.error)) {
          pending.reject(safeProtocolError(message.error.code))
        } else {
          pending.resolve(message.result)
        }
        return
      }

      if (typeof message.method === 'string') {
        this.send({
          id: message.id,
          error: { code: -32_601, message: 'Unsupported server request' }
        })
      }
      return
    }

    if (message.method === 'account/rateLimits/updated') {
      const incoming = parseRateLimitsPayload(message.params)
      if (incoming.windows.length === 0) return
      this.currentQuota = mergeQuotaStates(this.currentQuota, incoming)
      this.emit('quota', this.currentQuota)
      this.emitStatus(this.currentQuota.status, null)
    }
  }

  private handleDisconnect(
    child: ChildProcessWithoutNullStreams,
    reason: string
  ): void {
    if (this.child !== child) return
    this.child = null
    this.initialized = false
    this.clearRefreshTimer()
    this.lineReader?.close()
    this.lineReader = null
    this.rejectPending(new Error(reason))
    this.currentQuota = markQuotaReadFailure(this.currentQuota, reason)
    this.emit('quota', this.currentQuota)
    this.emitStatus(this.currentQuota.status, reason)
    if (!this.stopping) this.scheduleRestart()
  }

  private scheduleRestart(): void {
    if (this.restartTimer || this.stopping) return
    const delay = Math.min(
      this.options.restartBaseDelayMs * 2 ** this.restartAttempts,
      this.options.restartMaxDelayMs
    )
    this.restartAttempts += 1
    this.options.logger?.warn?.(`Codex App Server 将在 ${delay}ms 后重连`)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      void this.start().catch(() => this.scheduleRestart())
    }, delay)
    this.restartTimer.unref()
  }

  private clearRestartTimer(): void {
    if (!this.restartTimer) return
    clearTimeout(this.restartTimer)
    this.restartTimer = null
  }

  private startRefreshTimer(): void {
    this.clearRefreshTimer()
    this.refreshTimer = setInterval(() => {
      if (this.child && this.initialized && !this.stopping) {
        void this.refreshInternal()
      }
    }, this.options.refreshIntervalMs)
    this.refreshTimer.unref()
  }

  private clearRefreshTimer(): void {
    if (!this.refreshTimer) return
    clearInterval(this.refreshTimer)
    this.refreshTimer = null
  }

  private rejectPending(error: Error): void {
    for (const request of this.pending.values()) {
      clearTimeout(request.timeout)
      request.reject(error)
    }
    this.pending.clear()
  }

  private emitStatus(status: ServiceStatus, error: string | null): void {
    this.emit('status', status, error)
  }
}
