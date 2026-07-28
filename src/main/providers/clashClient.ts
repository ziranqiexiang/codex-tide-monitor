import { EventEmitter } from 'node:events'
import { access, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  fetch as undiciFetch,
  ProxyAgent,
  WebSocket as UndiciWebSocket,
  type RequestInit,
  type Response
} from 'undici'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'

import { calculateNodeScore } from '../../shared/scoring'
import type { NodeHealth, TrafficSample } from '../../shared/types'

const DEFAULT_LATENCY_URL = 'https://www.gstatic.com/generate_204'
const CONTROLLER_TIMEOUT_MS = 6_000
const MAX_DOWNLOAD_SAMPLE_BYTES = 1_048_576

const ConfigFileSchema = z
  .object({
    'external-controller': z.union([z.string(), z.number()]).optional(),
    'external-controller-tls': z.union([z.string(), z.number()]).optional(),
    secret: z.union([z.string(), z.number()]).optional(),
    'mixed-port': z.coerce.number().int().min(1).max(65_535).optional(),
    port: z.coerce.number().int().min(1).max(65_535).optional()
  })
  .passthrough()

const VersionSchema = z.object({ version: z.string().min(1) }).passthrough()
const RuntimeConfigSchema = z
  .object({
    mode: z.string().optional(),
    'mixed-port': z.number().int().min(0).max(65_535).optional(),
    port: z.number().int().min(0).max(65_535).optional()
  })
  .passthrough()

const ProxyRecordSchema = z
  .object({
    type: z.string().min(1),
    now: z.string().optional(),
    all: z.array(z.string()).optional(),
    alive: z.boolean().optional(),
    history: z
      .array(
        z
          .object({
            time: z.string().optional(),
            delay: z.number().nonnegative()
          })
          .passthrough()
      )
      .optional()
  })
  .passthrough()

const ProxiesSchema = z
  .object({
    proxies: z.record(z.string(), ProxyRecordSchema)
  })
  .passthrough()

const DelaySchema = z.object({ delay: z.number().positive().finite() }).passthrough()
const TrafficSchema = z
  .object({
    up: z.number().nonnegative().finite(),
    down: z.number().nonnegative().finite()
  })
  .passthrough()

type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>
type ProxyRecord = z.infer<typeof ProxyRecordSchema>
type ProxyMap = Record<string, ProxyRecord>
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

interface TrafficSocket {
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
  addEventListener(type: 'close' | 'error', listener: () => void): void
  close(): void
}

type TrafficSocketFactory = (url: string, headers: Record<string, string>) => TrafficSocket

export interface ClashConnectionConfig {
  controllerUrl: string
  secret: string
  mixedPort: number | null
  configPath: string
}

export interface ClashClientOptions {
  controllerUrl?: string | null
  secret?: string | null
  mixedPort?: number | null
  configPaths?: readonly string[]
  fetch?: FetchLike
  webSocketFactory?: TrafficSocketFactory
  now?: () => number
}

export interface ProxyCatalog {
  selector: string
  currentNode: string | null
  candidates: string[]
  mode: string | null
}

export class ClashClientError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'CONFIG_NOT_FOUND'
      | 'CONFIG_INVALID'
      | 'CONTROLLER_UNAVAILABLE'
      | 'AUTH_FAILED'
      | 'RESPONSE_INVALID'
      | 'SELECTOR_NOT_FOUND'
      | 'REQUEST_FAILED'
  ) {
    super(message)
    this.name = 'ClashClientError'
  }
}

export function defaultClashConfigPaths(): string[] {
  const appData = process.env.APPDATA
  const localAppData = process.env.LOCALAPPDATA
  const home = homedir()
  const roots = [
    appData ? join(appData, 'io.github.clash-verge-rev.clash-verge-rev') : null,
    localAppData ? join(localAppData, 'io.github.clash-verge-rev.clash-verge-rev') : null,
    join(home, '.config', 'clash-verge')
  ].filter((value): value is string => value !== null)

  return roots.flatMap((root) => [
    join(root, 'config.yaml'),
    join(root, 'config.yml'),
    join(root, 'clash-verge.yaml'),
    join(root, 'clash-verge.yml')
  ])
}

function normalizeControllerUrl(rawValue: string | number, tls: boolean): string {
  const text = String(rawValue).trim()
  if (!text) {
    throw new ClashClientError('Clash 控制地址为空', 'CONFIG_INVALID')
  }

  const withProtocol = /^[a-z]+:\/\//iu.test(text) ? text : `${tls ? 'https' : 'http'}://${text}`
  let parsed: URL
  try {
    parsed = new URL(withProtocol)
  } catch {
    throw new ClashClientError('Clash 控制地址格式无效', 'CONFIG_INVALID')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ClashClientError('Clash 控制地址必须使用 HTTP 或 HTTPS', 'CONFIG_INVALID')
  }
  if (parsed.hostname === '0.0.0.0' || parsed.hostname === '::') {
    parsed.hostname = parsed.hostname === '::' ? '[::1]' : '127.0.0.1'
  }
  parsed.pathname = ''
  parsed.search = ''
  parsed.hash = ''
  return parsed.toString().replace(/\/$/u, '')
}

export function parseClashConfig(source: string, configPath = 'config.yaml'): ClashConnectionConfig {
  let document: unknown
  try {
    document = parseYaml(source)
  } catch {
    throw new ClashClientError('Clash 配置文件不是有效的 YAML', 'CONFIG_INVALID')
  }

  const parsed = ConfigFileSchema.safeParse(document)
  if (!parsed.success) {
    throw new ClashClientError('Clash 配置中的控制端口或代理端口无效', 'CONFIG_INVALID')
  }

  const tls = parsed.data['external-controller'] === undefined
  const controller = parsed.data['external-controller'] ?? parsed.data['external-controller-tls']
  if (controller === undefined) {
    throw new ClashClientError('Clash 配置未启用 external-controller', 'CONFIG_INVALID')
  }

  return {
    controllerUrl: normalizeControllerUrl(controller, tls),
    secret: parsed.data.secret === undefined ? '' : String(parsed.data.secret),
    mixedPort: parsed.data['mixed-port'] ?? parsed.data.port ?? null,
    configPath
  }
}

export async function discoverClashConfig(
  configPaths: readonly string[] = defaultClashConfigPaths()
): Promise<ClashConnectionConfig> {
  let foundExistingFile = false
  for (const configPath of configPaths) {
    try {
      await access(configPath)
      foundExistingFile = true
      const source = await readFile(configPath, 'utf8')
      return parseClashConfig(source, configPath)
    } catch (error) {
      if (error instanceof ClashClientError) continue
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'EACCES') {
        continue
      }
    }
  }

  throw new ClashClientError(
    foundExistingFile
      ? '找到了 Clash 配置，但未发现可用的 external-controller'
      : '未找到 Clash Verge Rev 的 config.yaml',
    foundExistingFile ? 'CONFIG_INVALID' : 'CONFIG_NOT_FOUND'
  )
}

function linkedTimeoutSignal(
  parent: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const abortFromParent = (): void => controller.abort(parent?.reason)
  if (parent?.aborted) abortFromParent()
  else parent?.addEventListener('abort', abortFromParent, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs)
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', abortFromParent)
    }
  }
}

function readableError(error: unknown, fallback: string): Error {
  if (error instanceof ClashClientError) return error
  if (error instanceof z.ZodError) {
    return new ClashClientError('Clash 返回了无法识别的数据格式', 'RESPONSE_INVALID')
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return new ClashClientError('请求已取消或超时', 'REQUEST_FAILED')
  }
  return new ClashClientError(fallback, 'REQUEST_FAILED')
}

const GROUP_TYPES = new Set([
  'Selector',
  'URLTest',
  'Fallback',
  'LoadBalance',
  'Relay',
  'Compatible'
])
const BUILT_IN_NAMES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'GLOBAL'])

function chooseSelector(proxies: ProxyMap, preferred: string | null | undefined): string {
  if (preferred && proxies[preferred]?.type === 'Selector') return preferred

  const global = proxies.GLOBAL
  if (global?.type === 'Selector') {
    const nested = global.now ? proxies[global.now] : undefined
    if (nested?.type === 'Selector') return global.now as string
    return 'GLOBAL'
  }

  const selectors = Object.entries(proxies).filter(([, proxy]) => proxy.type === 'Selector')
  const named = selectors.find(([name]) => /节点|代理|proxy|select/i.test(name))
  const chosen = named ?? selectors[0]
  if (!chosen) {
    throw new ClashClientError('Clash 配置中没有可切换的 Selector', 'SELECTOR_NOT_FOUND')
  }
  return chosen[0]
}

function listCandidates(selectorName: string, proxies: ProxyMap): string[] {
  const selector = proxies[selectorName]
  const all = selector?.all ?? []
  const unique = [...new Set(all)].filter((name) => name !== selectorName && !BUILT_IN_NAMES.has(name))
  const leafNodes = unique.filter((name) => {
    const proxy = proxies[name]
    return proxy !== undefined && !GROUP_TYPES.has(proxy.type)
  })
  return leafNodes.length > 0 ? leafNodes : unique
}

async function decodeWebSocketData(data: unknown): Promise<unknown> {
  if (typeof data === 'string') return JSON.parse(data)
  if (data instanceof ArrayBuffer) return JSON.parse(Buffer.from(data).toString('utf8'))
  if (ArrayBuffer.isView(data)) {
    return JSON.parse(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8'))
  }
  if (
    typeof data === 'object' &&
    data !== null &&
    'text' in data &&
    typeof (data as { text?: unknown }).text === 'function'
  ) {
    return JSON.parse(await (data as { text: () => Promise<string> }).text())
  }
  throw new Error('Unsupported WebSocket message')
}

export class ClashClient extends EventEmitter {
  private readonly fetchImpl: FetchLike
  private readonly webSocketFactory: TrafficSocketFactory
  private readonly now: () => number
  private readonly configuredControllerUrl: string | null | undefined
  private readonly configuredSecret: string | null | undefined
  private readonly configuredMixedPort: number | null | undefined
  private readonly configPaths: readonly string[]
  private controllerUrl: string | null = null
  private secret = ''
  private mixedPort: number | null = null
  private proxyAgent: ProxyAgent | null = null
  private trafficSocket: TrafficSocket | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private running = false
  private traffic: TrafficSample = {
    upBps: 0,
    downBps: 0,
    upTotalBytes: 0,
    downTotalBytes: 0,
    sampledAt: Date.now()
  }

  constructor(options: ClashClientOptions = {}) {
    super()
    this.fetchImpl = options.fetch ?? undiciFetch
    this.webSocketFactory =
      options.webSocketFactory ??
      ((url, headers) => new UndiciWebSocket(url, { headers }) as unknown as TrafficSocket)
    this.now = options.now ?? Date.now
    this.configuredControllerUrl = options.controllerUrl
    this.configuredSecret = options.secret
    this.configuredMixedPort = options.mixedPort
    this.configPaths = options.configPaths ?? defaultClashConfigPaths()
    this.traffic.sampledAt = this.now()
  }

  async start(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      await this.ensureConnection()
      await Promise.all([
        this.requestController('/version', VersionSchema),
        this.requestController('/configs', RuntimeConfigSchema),
        this.requestController('/proxies', ProxiesSchema)
      ])
      await this.refreshRuntimeConfig()
      this.openTrafficSocket()
    } catch (error) {
      this.running = false
      throw readableError(error, '无法连接 Clash 控制器')
    }
  }

  async stop(): Promise<void> {
    this.running = false
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.trafficSocket?.close()
    this.trafficSocket = null
    if (this.proxyAgent) {
      await this.proxyAgent.close()
      this.proxyAgent = null
    }
  }

  getTrafficSnapshot(): TrafficSample {
    return { ...this.traffic }
  }

  async getProxyCatalog(
    preferredSelector?: string | null,
    signal?: AbortSignal
  ): Promise<ProxyCatalog> {
    await this.ensureConnection()
    const init: RequestInit = signal ? { signal } : {}
    const [runtime, proxyResponse] = await Promise.all([
      this.requestController('/configs', RuntimeConfigSchema, init),
      this.requestController('/proxies', ProxiesSchema, init)
    ])
    this.applyRuntimeConfig(runtime)

    const selector = chooseSelector(proxyResponse.proxies, preferredSelector)
    const selected = proxyResponse.proxies[selector]
    return {
      selector,
      currentNode: selected?.now ?? null,
      candidates: listCandidates(selector, proxyResponse.proxies),
      mode: runtime.mode ?? null
    }
  }

  async getStatus(): Promise<NodeHealth> {
    const probedAt = this.now()
    try {
      const catalog = await this.getProxyCatalog()
      if (!catalog.currentNode) {
        throw new ClashClientError('当前 Selector 没有选中的节点', 'RESPONSE_INVALID')
      }
      const latencyMs = await this.measureDelay(
        catalog.currentNode,
        DEFAULT_LATENCY_URL,
        4_000
      )
      const score = calculateNodeScore(
        {
          reachability: 1,
          latencyMs,
          jitterMs: null,
          downloadMbps: null,
          uploadMbps: null,
          stability: 1
        },
        { normalizeAvailable: true }
      )
      return {
        status: 'ready',
        state: score >= 80 ? 'healthy' : score >= 60 ? 'warning' : 'critical',
        mode: catalog.mode,
        selector: catalog.selector,
        currentNode: catalog.currentNode,
        candidateCount: catalog.candidates.length,
        benchmark: {
          latencyMs,
          jitterMs: null,
          reachability: 1,
          downloadMbps: null,
          uploadMbps: null,
          score,
          measuredAt: probedAt
        },
        lastProbeAt: probedAt,
        error: null
      }
    } catch (error) {
      const message = readableError(error, '无法读取 Clash 节点状态').message
      return {
        status: 'unavailable',
        state: 'unavailable',
        mode: null,
        selector: null,
        currentNode: null,
        candidateCount: 0,
        benchmark: null,
        lastProbeAt: probedAt,
        error: message
      }
    }
  }

  async measureDelay(
    nodeName: string,
    targetUrl: string,
    timeoutMs = 5_000,
    signal?: AbortSignal
  ): Promise<number> {
    if (!nodeName) throw new ClashClientError('节点名称为空', 'REQUEST_FAILED')
    const query = new URLSearchParams({ timeout: String(timeoutMs), url: targetUrl })
    const init: RequestInit = signal ? { signal } : {}
    const response = await this.requestController(
      `/proxies/${encodeURIComponent(nodeName)}/delay?${query.toString()}`,
      DelaySchema,
      init,
      timeoutMs + 1_000
    )
    return response.delay
  }

  async selectNode(selector: string, nodeName: string, signal?: AbortSignal): Promise<void> {
    const init: RequestInit = {
      method: 'PUT',
      body: JSON.stringify({ name: nodeName }),
      headers: { 'content-type': 'application/json' },
      ...(signal ? { signal } : {})
    }
    await this.requestControllerNoContent(
      `/proxies/${encodeURIComponent(selector)}`,
      init,
      5_000
    )
  }

  async verifySelection(
    selector: string,
    expectedNode: string,
    reachabilityUrl: string,
    signal?: AbortSignal
  ): Promise<boolean> {
    const catalog = await this.getProxyCatalog(selector, signal)
    if (catalog.currentNode !== expectedNode) return false
    return this.probeExternal(reachabilityUrl, signal)
  }

  async probeExternal(url: string, signal?: AbortSignal): Promise<boolean> {
    try {
      const response = await this.requestThroughMixedPort(url, {
        method: 'HEAD',
        redirect: 'manual',
        ...(signal ? { signal } : {})
      })
      await response.body?.cancel()
      return response.status >= 200 && response.status < 500
    } catch {
      return false
    }
  }

  async measureDownload(url: string, signal?: AbortSignal): Promise<number> {
    const startedAt = performance.now()
    const response = await this.requestThroughMixedPort(url, {
      method: 'GET',
      ...(signal ? { signal } : {})
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new ClashClientError(`下载测速服务返回 HTTP ${response.status}`, 'REQUEST_FAILED')
    }
    const declaredLength = Number(response.headers.get('content-length') ?? 0)
    if (declaredLength > MAX_DOWNLOAD_SAMPLE_BYTES) {
      await response.body?.cancel()
      throw new ClashClientError('下载测速样本超过 1 MB 安全上限', 'REQUEST_FAILED')
    }
    const bytes = (await response.arrayBuffer()).byteLength
    if (bytes > MAX_DOWNLOAD_SAMPLE_BYTES) {
      throw new ClashClientError('下载测速样本超过 1 MB 安全上限', 'REQUEST_FAILED')
    }
    const elapsedSeconds = Math.max((performance.now() - startedAt) / 1_000, 0.001)
    return Math.round(((bytes * 8) / elapsedSeconds / 1_000_000) * 100) / 100
  }

  async measureUpload(url: string, signal?: AbortSignal): Promise<number> {
    const sample = Buffer.alloc(64 * 1_024, 0x61)
    const startedAt = performance.now()
    const response = await this.requestThroughMixedPort(url, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: sample,
      ...(signal ? { signal } : {})
    })
    await response.body?.cancel()
    if (!response.ok) {
      throw new ClashClientError(`上传测速服务返回 HTTP ${response.status}`, 'REQUEST_FAILED')
    }
    const elapsedSeconds = Math.max((performance.now() - startedAt) / 1_000, 0.001)
    return Math.round(((sample.byteLength * 8) / elapsedSeconds / 1_000_000) * 100) / 100
  }

  private async ensureConnection(): Promise<void> {
    if (this.controllerUrl) return
    let discovered: ClashConnectionConfig | null = null
    const needsDiscovery =
      !this.configuredControllerUrl ||
      this.configuredSecret === undefined ||
      this.configuredMixedPort === undefined
    if (needsDiscovery) {
      try {
        discovered = await discoverClashConfig(this.configPaths)
      } catch (error) {
        if (!this.configuredControllerUrl) throw error
      }
    }

    this.controllerUrl = this.configuredControllerUrl
      ? normalizeControllerUrl(this.configuredControllerUrl, false)
      : (discovered?.controllerUrl ?? null)
    this.secret =
      this.configuredSecret === undefined
        ? (discovered?.secret ?? '')
        : (this.configuredSecret ?? '')
    this.mixedPort =
      this.configuredMixedPort === undefined
        ? (discovered?.mixedPort ?? null)
        : this.configuredMixedPort

    if (!this.controllerUrl) {
      throw new ClashClientError('无法确定 Clash 控制地址', 'CONFIG_NOT_FOUND')
    }
  }

  private async refreshRuntimeConfig(): Promise<void> {
    const runtime = await this.requestController('/configs', RuntimeConfigSchema)
    this.applyRuntimeConfig(runtime)
  }

  private applyRuntimeConfig(runtime: RuntimeConfig): void {
    const runtimeReportsPort =
      runtime['mixed-port'] !== undefined || runtime.port !== undefined
    const nextPort =
      [runtime['mixed-port'], runtime.port].find(
        (port): port is number => port !== undefined && port > 0
      ) ?? (runtimeReportsPort ? null : this.mixedPort)
    if (nextPort !== this.mixedPort) {
      this.mixedPort = nextPort
      if (this.proxyAgent) {
        void this.proxyAgent.close()
        this.proxyAgent = null
      }
    }
  }

  private async requestController<T extends z.ZodType>(
    path: string,
    schema: T,
    init: RequestInit = {},
    timeoutMs = CONTROLLER_TIMEOUT_MS
  ): Promise<z.output<T>> {
    await this.ensureConnection()
    const timed = linkedTimeoutSignal(init.signal ?? undefined, timeoutMs)
    try {
      const response = await this.fetchImpl(`${this.controllerUrl}${path}`, {
        ...init,
        signal: timed.signal,
        headers: {
          accept: 'application/json',
          ...(this.secret ? { authorization: `Bearer ${this.secret}` } : {}),
          ...init.headers
        }
      })
      if (response.status === 401) {
        throw new ClashClientError('Clash 控制密钥不正确', 'AUTH_FAILED')
      }
      if (!response.ok) {
        throw new ClashClientError(
          `Clash 控制器请求失败（HTTP ${response.status}）`,
          'CONTROLLER_UNAVAILABLE'
        )
      }
      return schema.parse(await response.json())
    } catch (error) {
      throw readableError(error, 'Clash 控制器暂时不可用')
    } finally {
      timed.cleanup()
    }
  }

  private async requestControllerNoContent(
    path: string,
    init: RequestInit,
    timeoutMs: number
  ): Promise<void> {
    await this.ensureConnection()
    const timed = linkedTimeoutSignal(init.signal ?? undefined, timeoutMs)
    try {
      const response = await this.fetchImpl(`${this.controllerUrl}${path}`, {
        ...init,
        signal: timed.signal,
        headers: {
          accept: 'application/json',
          ...(this.secret ? { authorization: `Bearer ${this.secret}` } : {}),
          ...init.headers
        }
      })
      if (response.status === 401) {
        throw new ClashClientError('Clash 控制密钥不正确', 'AUTH_FAILED')
      }
      if (!response.ok) {
        throw new ClashClientError(
          `节点切换请求失败（HTTP ${response.status}）`,
          'CONTROLLER_UNAVAILABLE'
        )
      }
    } catch (error) {
      throw readableError(error, '无法切换 Clash 节点')
    } finally {
      timed.cleanup()
    }
  }

  private async requestThroughMixedPort(url: string, init: RequestInit): Promise<Response> {
    if (!this.mixedPort) {
      throw new ClashClientError('Clash 未启用 mixed-port，无法执行链路测速', 'CONFIG_INVALID')
    }
    if (!this.proxyAgent) {
      this.proxyAgent = new ProxyAgent(`http://127.0.0.1:${this.mixedPort}`)
    }
    const requestSignal = init.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(8_000)])
      : AbortSignal.timeout(8_000)
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: requestSignal,
        dispatcher: this.proxyAgent
      })
    } catch (error) {
      throw readableError(error, '通过当前 Clash 节点访问测速服务失败')
    }
  }

  private openTrafficSocket(): void {
    if (!this.controllerUrl || this.trafficSocket) return
    const wsUrl = new URL(`${this.controllerUrl}/traffic`)
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:'
    const headers = this.secret ? { authorization: `Bearer ${this.secret}` } : {}
    const socket = this.webSocketFactory(wsUrl.toString(), headers)
    this.trafficSocket = socket

    socket.addEventListener('message', (event) => {
      void this.handleTrafficMessage(event.data)
    })
    const reconnect = (): void => {
      if (this.trafficSocket === socket) this.trafficSocket = null
      if (!this.running || this.reconnectTimer) return
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null
        if (this.running) this.openTrafficSocket()
      }, 2_000)
    }
    socket.addEventListener('close', reconnect)
    socket.addEventListener('error', reconnect)
  }

  private async handleTrafficMessage(data: unknown): Promise<void> {
    try {
      const parsed = TrafficSchema.parse(await decodeWebSocketData(data))
      const sampledAt = this.now()
      const elapsedSeconds = Math.max((sampledAt - this.traffic.sampledAt) / 1_000, 0)
      this.traffic = {
        upBps: parsed.up,
        downBps: parsed.down,
        upTotalBytes: this.traffic.upTotalBytes + parsed.up * elapsedSeconds,
        downTotalBytes: this.traffic.downTotalBytes + parsed.down * elapsedSeconds,
        sampledAt
      }
      this.emit('traffic', this.getTrafficSnapshot())
    } catch {
      // 丢弃单条异常数据。禁止把可能含控制信息的原始消息写入日志。
    }
  }
}
