import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Headers, Response, type RequestInit } from 'undici'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ClashClient,
  discoverClashConfig,
  parseClashConfig
} from '../src/main/providers/clashClient'
import { NodeScanner } from '../src/main/providers/nodeScanner'
import type { AppSettings, ScanProgress, TrafficSample } from '../src/shared/types'

class FakeTrafficSocket {
  private readonly listeners = new Map<string, Array<(event: { data: unknown }) => void>>()
  closed = false

  addEventListener(type: 'message' | 'close' | 'error', listener: (event: { data: unknown }) => void): void {
    const listeners = this.listeners.get(type) ?? []
    listeners.push(listener)
    this.listeners.set(type, listeners)
  }

  emit(type: 'message' | 'close' | 'error', data: unknown = null): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ data })
  }

  close(): void {
    this.closed = true
    this.emit('close')
  }
}

const temporaryDirectories: string[] = []

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })

const baseSettings: AppSettings = {
  theme: 'system',
  windowMode: 'orb',
  alwaysOnTop: true,
  autoStart: false,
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
    chatgpt: 'https://chatgpt.com',
    latency: 'https://www.gstatic.com/generate_204',
    download: 'https://speed.cloudflare.com/__down?bytes=200000',
    upload: 'https://speed.cloudflare.com/__up'
  },
  deepScanAcknowledged: true,
  lastWindowBounds: null
}

describe('Clash 配置发现', () => {
  it('解析 controller、secret 与 mixed-port，并把监听全地址改为本机地址', () => {
    const result = parseClashConfig(
      [
        'external-controller: 0.0.0.0:9097',
        'mixed-port: 7897',
        'secret: test-only-secret'
      ].join('\n'),
      'D:\\test\\config.yaml'
    )
    expect(result).toEqual({
      controllerUrl: 'http://127.0.0.1:9097',
      secret: 'test-only-secret',
      mixedPort: 7897,
      configPath: 'D:\\test\\config.yaml'
    })
  })

  it('跳过无效候选并发现有效 config.yaml', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'codex-tide-clash-'))
    temporaryDirectories.push(directory)
    const invalidPath = join(directory, 'old.yaml')
    const validPath = join(directory, 'config.yaml')
    await writeFile(invalidPath, 'mode: rule\n', 'utf8')
    await writeFile(
      validPath,
      'external-controller: 127.0.0.1:9090\nmixed-port: 7890\nsecret: ""\n',
      'utf8'
    )

    await expect(discoverClashConfig([invalidPath, validPath])).resolves.toMatchObject({
      controllerUrl: 'http://127.0.0.1:9090',
      mixedPort: 7890,
      configPath: validPath
    })
  })
})

describe('ClashClient', () => {
  it('校验 REST 响应、识别 GLOBAL 下的用户 Selector，并接收实时流量', async () => {
    const socket = new FakeTrafficSocket()
    let now = 1_000
    const requestHeaders: Array<string | null> = []
    const fetchMock = vi.fn(async (input: string, init?: RequestInit): Promise<Response> => {
      requestHeaders.push(new Headers(init?.headers).get('authorization'))
      const url = new URL(input)
      if (url.pathname === '/version') return jsonResponse({ version: 'v1.19.0' })
      if (url.pathname === '/configs') return jsonResponse({ mode: 'rule', 'mixed-port': 7897 })
      if (url.pathname === '/proxies') {
        return jsonResponse({
          proxies: {
            GLOBAL: { type: 'Selector', now: '节点选择', all: ['节点选择', 'DIRECT'] },
            节点选择: { type: 'Selector', now: '东京 A', all: ['东京 A', '香港 B', 'DIRECT'] },
            '东京 A': { type: 'Shadowsocks', alive: true },
            '香港 B': { type: 'VLESS', alive: true },
            DIRECT: { type: 'Direct', alive: true }
          }
        })
      }
      if (url.pathname.includes('/delay')) return jsonResponse({ delay: 86 })
      throw new Error(`未模拟的请求：${url.pathname}`)
    })
    const client = new ClashClient({
      controllerUrl: 'http://127.0.0.1:9097',
      secret: 'memory-only-secret',
      mixedPort: 7897,
      fetch: fetchMock,
      webSocketFactory: () => socket,
      now: () => now
    })

    await client.start()
    await expect(client.getProxyCatalog()).resolves.toEqual({
      selector: '节点选择',
      currentNode: '东京 A',
      candidates: ['东京 A', '香港 B'],
      mode: 'rule'
    })
    expect(requestHeaders.every((header) => header === 'Bearer memory-only-secret')).toBe(true)

    const trafficPromise = new Promise<TrafficSample>((resolve) => client.once('traffic', resolve))
    now = 2_000
    socket.emit('message', JSON.stringify({ up: 1_024, down: 4_096 }))
    await expect(trafficPromise).resolves.toMatchObject({
      upBps: 1_024,
      downBps: 4_096,
      upTotalBytes: 1_024,
      downTotalBytes: 4_096,
      sampledAt: 2_000
    })
    await client.stop()
    expect(socket.closed).toBe(true)
  })

  it('响应结构异常时返回中文可读的 unavailable 状态', async () => {
    const fetchMock = vi.fn(async (input: string): Promise<Response> => {
      const url = new URL(input)
      if (url.pathname === '/configs') return jsonResponse({ mode: 'rule', 'mixed-port': 7897 })
      if (url.pathname === '/proxies') return jsonResponse({ unexpected: true })
      return jsonResponse({ version: 'v1.19.0' })
    })
    const client = new ClashClient({
      controllerUrl: 'http://127.0.0.1:9097',
      secret: '',
      mixedPort: 7897,
      fetch: fetchMock,
      webSocketFactory: () => new FakeTrafficSocket()
    })

    const status = await client.getStatus()
    expect(status.status).toBe('unavailable')
    expect(status.error).toContain('无法识别的数据格式')
  })
})

describe('NodeScanner 回滚事务', () => {
  it('仅测速只做延迟探测并给出排名，绝不调用节点选择接口', async () => {
    let currentNode = '节点 A'
    const fakeClient = {
      getProxyCatalog: vi.fn(async () => ({
        selector: '节点选择',
        currentNode,
        candidates: ['节点 A', '节点 B', '节点 C'],
        mode: 'rule'
      })),
      measureDelay: vi.fn(async (name: string) => {
        if (name === '节点 B') return 45
        if (name === '节点 C') return 120
        return 320
      }),
      selectNode: vi.fn(async (_selector: string, name: string) => {
        currentNode = name
      })
    }
    const scanner = new NodeScanner(fakeClient as unknown as ClashClient)
    const progress: ScanProgress[] = []

    const result = await scanner.start(
      { ...baseSettings, deepScanAcknowledged: false },
      (event) => progress.push(event),
      'preview'
    )

    expect(result).toMatchObject({
      mode: 'preview',
      previousNode: '节点 A',
      targetNode: '节点 B',
      switched: false,
      rolledBack: false
    })
    expect(result.reason).toContain('当前节点未改变')
    expect(fakeClient.selectNode).not.toHaveBeenCalled()
    expect(fakeClient.measureDelay).toHaveBeenCalledTimes(3)
    expect(currentNode).toBe('节点 A')
    expect(progress.at(-1)).toMatchObject({ mode: 'preview', phase: 'completed' })
    expect(progress.at(-1)?.candidates[0]?.name).toBe('节点 B')
  })

  it('新节点最终验证失败时恢复扫描前节点，不触碰真实 Clash', async () => {
    let currentNode = '节点 A'
    const selections: string[] = []
    const fakeClient = {
      getProxyCatalog: vi.fn(async () => ({
        selector: '节点选择',
        currentNode,
        candidates: ['节点 A', '节点 B'],
        mode: 'rule'
      })),
      measureDelay: vi.fn(async (name: string) => (name === '节点 B' ? 80 : 400)),
      selectNode: vi.fn(async (_selector: string, name: string) => {
        currentNode = name
        selections.push(name)
      }),
      measureDownload: vi.fn(async () => 50),
      measureUpload: vi.fn(async () => 20),
      verifySelection: vi.fn(async () => false)
    }
    const scanner = new NodeScanner(fakeClient as unknown as ClashClient)
    const progress: ScanProgress[] = []

    const result = await scanner.start(baseSettings, (event) => progress.push(event))

    expect(result).toMatchObject({
      mode: 'switch',
      previousNode: '节点 A',
      targetNode: '节点 B',
      switched: false,
      verified: false,
      rolledBack: true
    })
    expect(result.reason).toContain('已恢复原节点')
    expect(currentNode).toBe('节点 A')
    expect(selections).toEqual(['节点 B', '节点 A'])
    expect(progress.at(-1)?.phase).toBe('failed')
  })

  it('候选复测不轮换节点，只在最终验证前选择目标一次', async () => {
    let currentNode = '节点 A'
    const selections: string[] = []
    const fakeClient = {
      getProxyCatalog: vi.fn(async () => ({
        selector: '节点选择',
        currentNode,
        candidates: ['节点 A', '节点 B', '节点 C'],
        mode: 'rule'
      })),
      measureDelay: vi.fn(async (name: string) => {
        if (name === '节点 B') return 45
        if (name === '节点 C') return 160
        return 360
      }),
      selectNode: vi.fn(async (_selector: string, name: string) => {
        currentNode = name
        selections.push(name)
      }),
      verifySelection: vi.fn(async () => true)
    }
    const scanner = new NodeScanner(fakeClient as unknown as ClashClient)

    const result = await scanner.start(baseSettings)

    expect(result).toMatchObject({
      mode: 'switch',
      previousNode: '节点 A',
      targetNode: '节点 B',
      switched: true,
      verified: true,
      rolledBack: false
    })
    expect(selections).toEqual(['节点 B'])
    expect(currentNode).toBe('节点 B')
  })

  it('候选复测阶段取消时从未切换节点，因此无需回滚', async () => {
    let currentNode = '节点 A'
    const selections: string[] = []
    const fakeClient = {
      getProxyCatalog: vi.fn(async () => ({
        selector: '节点选择',
        currentNode,
        candidates: ['节点 A', '节点 B'],
        mode: 'rule'
      })),
      measureDelay: vi.fn(async (name: string) => (name === '节点 B' ? 80 : 400)),
      selectNode: vi.fn(async (_selector: string, name: string) => {
        currentNode = name
        selections.push(name)
      }),
      measureDownload: vi.fn(async () => 50),
      measureUpload: vi.fn(async () => 20),
      verifySelection: vi.fn(async () => true)
    }
    const scanner = new NodeScanner(fakeClient as unknown as ClashClient)
    let cancellation: Promise<void> | null = null

    const result = await scanner.start(baseSettings, (event) => {
      if (event.phase === 'deep' && event.completed === 0 && !cancellation) {
        cancellation = scanner.cancel()
      }
    })
    await cancellation

    expect(result.reason).toBe('节点扫描已取消')
    expect(result.rolledBack).toBe(false)
    expect(currentNode).toBe('节点 A')
    expect(selections).toEqual([])
  })
})
