import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/renderer/src/App'
import type { AppSnapshot, CodexMonitorApi, WindowMode } from '../src/shared/types'

let openSettingsRequest: (() => void) | null = null

function makeSnapshot(mode: WindowMode = 'orb'): AppSnapshot {
  const now = Date.now()
  return {
    appVersion: '0.1.0',
    windowMode: mode,
    quota: {
      status: 'ready',
      planType: 'Plus',
      resetCreditsAvailable: 1,
      lastUpdatedAt: now - 4_000,
      error: null,
      windows: [
        {
          id: 'five-hour',
          kind: 'fiveHour',
          label: '5 小时',
          usedPercent: 63,
          remainingPercent: 37,
          windowDurationMins: 300,
          resetsAt: now + 80 * 60_000,
          fetchedAt: now,
          stale: false
        },
        {
          id: 'weekly',
          kind: 'weekly',
          label: '每周',
          usedPercent: 42,
          remainingPercent: 58,
          windowDurationMins: 10_080,
          resetsAt: now + 4 * 24 * 60 * 60_000,
          fetchedAt: now,
          stale: false
        }
      ]
    },
    traffic: {
      upBps: 16_384,
      downBps: 2_097_152,
      upTotalBytes: 4_194_304,
      downTotalBytes: 1_073_741_824,
      sampledAt: now
    },
    node: {
      status: 'ready',
      state: 'healthy',
      mode: 'Rule',
      selector: 'GLOBAL',
      currentNode: 'JP-01',
      candidateCount: 33,
      benchmark: {
        latencyMs: 48,
        jitterMs: 6,
        reachability: 1,
        downloadMbps: 82.4,
        uploadMbps: 18.7,
        score: 88,
        measuredAt: now - 20_000
      },
      lastProbeAt: now,
      error: null
    },
    scan: {
      mode: 'preview',
      phase: 'idle',
      completed: 0,
      total: 0,
      message: '待命',
      candidates: [],
      startedAt: null
    },
    lastSwitch: null,
    settings: {
      theme: 'system',
      windowMode: mode,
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
        chatgpt: 'https://chatgpt.com/',
        latency: 'https://www.gstatic.com/generate_204',
        download: 'https://speed.cloudflare.com/__down',
        upload: 'https://speed.cloudflare.com/__up'
      },
      deepScanAcknowledged: false,
      lastWindowBounds: null
    },
    history: {
      status: 'ready',
      rangeHours: 24,
      points: [],
      lastUpdatedAt: null
    },
    weather: {
      status: 'unavailable',
      enabled: false,
      locationName: null,
      temperatureC: null,
      apparentTemperatureC: null,
      weatherCode: null,
      windKph: null,
      isDay: null,
      observedAt: null,
      error: null
    },
    tiboBriefing: {
      status: 'unavailable',
      enabled: false,
      credentialConfigured: false,
      posts: [],
      unreadCount: 0,
      lastCheckedAt: null,
      error: null
    }
  }
}

function installApi(snapshot: AppSnapshot): CodexMonitorApi {
  const api: CodexMonitorApi = {
    getSnapshot: vi.fn().mockResolvedValue(snapshot),
    subscribeSnapshot: vi.fn().mockReturnValue(vi.fn()),
    subscribeOpenSettings: vi.fn().mockImplementation((listener: () => void) => {
      openSettingsRequest = listener
      return () => {
        if (openSettingsRequest === listener) openSettingsRequest = null
      }
    }),
    refreshQuota: vi.fn().mockResolvedValue(snapshot.quota),
    updateSettings: vi.fn().mockImplementation(async (patch) => ({ ...snapshot.settings, ...patch })),
    saveManualConnection: vi.fn().mockResolvedValue(snapshot.settings),
    startScan: vi.fn().mockResolvedValue({ accepted: true }),
    cancelScan: vi.fn().mockResolvedValue(undefined),
    setWindowMode: vi.fn().mockResolvedValue(undefined),
    moveWindow: vi.fn(),
    finishWindowDrag: vi.fn().mockResolvedValue(undefined),
    toggleAlwaysOnTop: vi.fn().mockResolvedValue(false),
    acknowledgeDeepScan: vi.fn().mockResolvedValue(undefined),
    exportDiagnostics: vi.fn().mockResolvedValue({ saved: false, path: null }),
    refreshTiboBriefing: vi.fn().mockResolvedValue(undefined),
    openExternal: vi.fn().mockResolvedValue(undefined),
    quit: vi.fn().mockResolvedValue(undefined)
  }
  Object.defineProperty(window, 'codexMonitor', {
    configurable: true,
    value: api
  })
  return api
}

beforeEach(() => {
  openSettingsRequest = null
  window.localStorage.clear()
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: false,
      media: '(prefers-color-scheme: dark)',
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn()
    }))
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('renderer', () => {
  it('uses the most urgent credible quota for the tide and renders both quota rings', async () => {
    installApi(makeSnapshot())
    const { container } = render(<App />)

    const tide = await screen.findByRole('img')
    expect(tide).toHaveAccessibleName(/5 小时，剩余37%/)
    expect(tide).toHaveAccessibleName(/上传16\.0 KB\/s，下载2\.0 MB\/s/)

    const fiveHourRing = container.querySelector('.quota-ring--five-hour')
    const weeklyRing = container.querySelector('.quota-ring--weekly')
    expect(fiveHourRing).toHaveAttribute('stroke-dasharray', '37 63')
    expect(weeklyRing).toHaveAttribute('stroke-dasharray', '58 42')
  })

  it('delays a single click for panel expansion and gives a double click to scanning', async () => {
    const snapshot = makeSnapshot()
    snapshot.settings.deepScanAcknowledged = true
    const api = installApi(snapshot)
    render(<App />)
    const orb = await screen.findByRole('button', { name: /单击展开/ })

    vi.useFakeTimers()
    fireEvent.click(orb, { detail: 1 })
    expect(api.setWindowMode).not.toHaveBeenCalled()
    fireEvent.doubleClick(orb)
    expect(api.startScan).toHaveBeenCalledTimes(1)
    expect(api.startScan).toHaveBeenCalledWith('switch')
    act(() => vi.advanceTimersByTime(270))
    expect(api.setWindowMode).not.toHaveBeenCalled()

    fireEvent.click(orb, { detail: 1 })
    act(() => vi.advanceTimersByTime(270))
    expect(api.setWindowMode).toHaveBeenCalledWith('panel')
  })

  it('requires an explicit first-scan acknowledgement before starting', async () => {
    const api = installApi(makeSnapshot())
    render(<App />)
    const orb = await screen.findByRole('button', { name: /双击测试/ })

    fireEvent.doubleClick(orb)
    expect(await screen.findByRole('dialog', { name: /第一次择优切换前/ })).toBeInTheDocument()
    expect(api.startScan).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '我已了解，开始测速' }))
    await act(async () => undefined)
    expect(api.acknowledgeDeepScan).toHaveBeenCalledTimes(1)
    expect(api.startScan).toHaveBeenCalledTimes(1)
    expect(api.startScan).toHaveBeenCalledWith('switch')
  })

  it('moves the native window on drag and suppresses the click action after movement', async () => {
    const snapshot = makeSnapshot()
    snapshot.settings.deepScanAcknowledged = true
    const api = installApi(snapshot)
    render(<App />)
    const orb = await screen.findByRole('button', { name: /拖动可移动/ })

    vi.useFakeTimers()
    fireEvent.pointerDown(orb, {
      button: 0,
      pointerId: 7,
      clientX: 30,
      clientY: 31,
      screenX: 430,
      screenY: 231
    })
    fireEvent.pointerMove(orb, {
      pointerId: 7,
      clientX: 39,
      clientY: 39,
      screenX: 450,
      screenY: 251
    })
    expect(document.documentElement.dataset.dragging).toBe('true')
    expect(document.documentElement.style.getPropertyValue('--slosh-angle')).not.toBe('0.00deg')
    fireEvent.pointerUp(orb, {
      pointerId: 7,
      clientX: 39,
      clientY: 39,
      screenX: 450,
      screenY: 251
    })
    expect(document.documentElement.dataset.dragging).toBe('settling')
    fireEvent.click(orb, { detail: 1 })
    act(() => vi.advanceTimersByTime(300))

    expect(api.moveWindow).toHaveBeenCalled()
    expect(api.finishWindowDrag).toHaveBeenCalled()
    expect(api.setWindowMode).not.toHaveBeenCalled()
  })

  it('shows panel metrics, advanced candidates and saves visual accessibility settings', async () => {
    const snapshot = makeSnapshot('panel')
    snapshot.scan.candidates = [
      {
        name: 'SG-02',
        score: 91,
        latencyMs: 42,
        jitterMs: 4,
        reachability: 1,
        downloadMbps: 93.1,
        uploadMbps: 21,
        eligible: true
      }
    ]
    const api = installApi(snapshot)
    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: 'PLUS' })).toBeInTheDocument()
    expect(screen.getByText(/更新 \d+月\d+日 \d{2}:\d{2}/u)).toBeInTheDocument()
    expect(screen.getByText('剩余重置 1 次')).toBeInTheDocument()
    expect(screen.getAllByText(/\d+月\d+日 \d{2}:\d{2} 重置/u)).toHaveLength(2)
    expect(screen.getByText('2.0 MB/s')).toBeInTheDocument()
    expect(container.querySelectorAll('.quota-ring-cap')).toHaveLength(2)
    expect(container.querySelectorAll('.quota-ring-flow')).toHaveLength(2)
    expect(container.querySelectorAll('.quota-ring-comet')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: '手动刷新 Codex 额度' }))
    await act(async () => undefined)
    expect(api.refreshQuota).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /高级详情/ }))
    expect(screen.getByText('SG-02')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '设置' }))
    const dialog = screen.getByRole('dialog', { name: /让潮汐更适合你/ })
    expect(dialog).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /深海微光/ }))
    expect(window.localStorage.getItem('codex-monitor-visual-variant')).toBe('abyss')

    fireEvent.change(screen.getByLabelText('控制地址'), {
      target: { value: 'http://127.0.0.1:9090' }
    })
    fireEvent.change(screen.getByLabelText('主选择器'), { target: { value: 'GLOBAL' } })
    fireEvent.change(screen.getByLabelText('控制密钥'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: '安全保存' }))
    expect(api.saveManualConnection).toHaveBeenCalledWith({
      controllerUrl: 'http://127.0.0.1:9090',
      selectorName: 'GLOBAL',
      secret: 'secret'
    })

    fireEvent.click(screen.getByRole('checkbox', { name: /减弱动画/ }))
    expect(api.updateSettings).toHaveBeenCalledWith({ reduceMotion: true })
  })

  it('runs preview-only ranking without acknowledgement and exposes service diagnostics', async () => {
    const snapshot = makeSnapshot('panel')
    snapshot.quota.error = '额度连接示例'
    const api = installApi(snapshot)
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: /仅测速排名/ }))
    expect(api.startScan).toHaveBeenCalledWith('preview')
    expect(api.acknowledgeDeepScan).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: /第一次择优切换前/ })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '诊断' }))
    expect(screen.getByRole('dialog', { name: '状态诊断中心' })).toBeInTheDocument()
    expect(screen.getByText('Codex App Server')).toBeInTheDocument()
    expect(screen.getByText('Mihomo 本机控制器')).toBeInTheDocument()
    expect(screen.getByText('Open-Meteo')).toBeInTheDocument()
    expect(screen.getByText('nitter.net → nt.vern.cc')).toBeInTheDocument()
    expect(screen.getByText('额度连接示例')).toBeInTheDocument()
    expect(screen.getAllByText('已暂停')).toHaveLength(2)
  })

  it('opens settings when the tray or context menu requests it', async () => {
    installApi(makeSnapshot('panel'))
    render(<App />)
    await screen.findByRole('heading', { name: 'PLUS' })

    act(() => openSettingsRequest?.())

    expect(screen.getByRole('dialog', { name: /让潮汐更适合你/ })).toBeInTheDocument()
  })

  it('keeps the last trustworthy weekly percentage while waiting for an official refresh', async () => {
    const snapshot = makeSnapshot('panel')
    snapshot.quota.status = 'stale'
    snapshot.quota.error = '部分额度窗口暂未更新'
    const weekly = snapshot.quota.windows.find((window) => window.kind === 'weekly')
    if (weekly) weekly.stale = true

    installApi(snapshot)
    render(<App />)

    expect(await screen.findByText('58')).toBeInTheDocument()
    expect(screen.getByText('等待官方刷新')).toBeInTheDocument()
    expect(screen.queryByText('已过期')).not.toBeInTheDocument()
  })

  it('hides a missing quota ring, explains the missing card, and restores the edge strip', async () => {
    const snapshot = makeSnapshot('edge')
    snapshot.quota.windows = snapshot.quota.windows.filter((window) => window.kind === 'fiveHour')
    const api = installApi(snapshot)
    const { container } = render(<App />)

    const strip = await screen.findByRole('button', { name: /单击恢复悬浮球/ })
    fireEvent.click(strip)
    expect(api.setWindowMode).toHaveBeenCalledWith('orb')

    // The edge mode intentionally avoids rendering the detailed core. Switch the pushed snapshot
    // shape to orb in a second mount to validate the absent weekly ring.
    cleanup()
    snapshot.windowMode = 'orb'
    snapshot.settings.windowMode = 'orb'
    installApi(snapshot)
    const orbRender = render(<App />)
    await screen.findByRole('img')
    const weeklyRing = orbRender.container.querySelector('.quota-ring--weekly')
    expect(weeklyRing).not.toBeInTheDocument()

    cleanup()
    snapshot.windowMode = 'panel'
    snapshot.settings.windowMode = 'panel'
    installApi(snapshot)
    render(<App />)
    expect(await screen.findByText('每周额度')).toBeInTheDocument()
    expect(screen.getByText('暂缺')).toBeInTheDocument()
    expect(screen.getByText('官方暂未返回')).toBeInTheDocument()
    expect(container).toBeDefined()
  })

  it('shows weather, reset-priority Tibo briefing and local 24-hour charts', async () => {
    const snapshot = makeSnapshot('panel')
    const now = Date.now()
    snapshot.weather = {
      status: 'ready',
      enabled: true,
      locationName: '成都 · 四川 · 中国',
      temperatureC: 31.2,
      apparentTemperatureC: 35.4,
      weatherCode: 2,
      windKph: 8.1,
      isDay: true,
      observedAt: now,
      error: null
    }
    snapshot.settings.weatherEnabled = true
    snapshot.settings.weatherCity = '成都'
    snapshot.settings.tiboFeedEnabled = true
    snapshot.tiboBriefing = {
      status: 'ready',
      enabled: true,
      credentialConfigured: true,
      unreadCount: 1,
      lastCheckedAt: now,
      error: null,
      posts: [
        {
          id: '123',
          createdAt: now - 30_000,
          priority: 'reset',
          summary: '重置消息：Tibo 宣布全部付费计划已重置。',
          excerpt: 'Codex usage limits have now been reset across all paid plans.',
          url: 'https://x.com/thsottiaux/status/123'
        }
      ]
    }
    snapshot.history.points = Array.from({ length: 8 }, (_, index) => ({
      timestamp: now - (7 - index) * 60_000,
      fiveHourRemaining: 70 - index,
      weeklyRemaining: 90 - index / 2,
      nodeScore: 82 + index,
      downBps: 1_024 * (index + 1),
      upBps: 512 * (index + 1)
    }))
    snapshot.history.lastUpdatedAt = now
    installApi(snapshot)
    const { container } = render(<App />)

    expect(await screen.findByText('31°')).toBeInTheDocument()
    expect(screen.getByText('RESET 中文重点')).toBeInTheDocument()
    expect(screen.getByText(/全部付费计划已重置/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '24h' }))
    expect(screen.getByRole('dialog', { name: '最近 24 小时历史' })).toBeInTheDocument()
    expect(screen.getByText('额度剩余')).toBeInTheDocument()
    expect(screen.getByText('节点健康分')).toBeInTheDocument()
    expect(container.querySelectorAll('.history-chart__line').length).toBeGreaterThanOrEqual(5)
  })

  it('shows the newest Tibo post first instead of pinning an older RESET message', async () => {
    const snapshot = makeSnapshot('panel')
    const now = Date.now()
    snapshot.settings.tiboFeedEnabled = true
    snapshot.tiboBriefing = {
      status: 'ready',
      enabled: true,
      credentialConfigured: false,
      unreadCount: 1,
      lastCheckedAt: now,
      error: null,
      posts: [
        {
          id: 'latest',
          createdAt: now - 30_000,
          priority: 'normal',
          summary: '新的开源安全工具已经发布，可用于发现、验证和修复代码漏洞。',
          excerpt: 'A newer ordinary update.',
          url: 'https://x.com/thsottiaux/status/2082241164850364555'
        },
        {
          id: 'older-reset',
          createdAt: now - 4 * 60 * 60_000,
          priority: 'reset',
          summary: '重置消息：较早的 RESET。',
          excerpt: 'An older reset.',
          url: 'https://x.com/thsottiaux/status/2081940052154933696'
        }
      ]
    }
    const api = installApi(snapshot)
    render(<App />)

    expect(
      await screen.findByText('新的开源安全工具已经发布，可用于发现、验证和修复代码漏洞。')
    ).toBeInTheDocument()
    expect(screen.queryByText('重置消息：较早的 RESET。')).not.toBeInTheDocument()
    expect(screen.getByText('Tibo 中文简报')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '刷新 Tibo 动态' }))
    expect(api.refreshTiboBriefing).toHaveBeenCalledOnce()
  })

  it('automatically rotates through recent Tibo posts while keeping the newest one first', async () => {
    vi.useFakeTimers()
    const snapshot = makeSnapshot('panel')
    const now = Date.now()
    snapshot.settings.tiboFeedEnabled = true
    snapshot.tiboBriefing = {
      status: 'ready',
      enabled: true,
      credentialConfigured: false,
      unreadCount: 2,
      lastCheckedAt: now,
      error: null,
      posts: [
        {
          id: 'first',
          createdAt: now,
          priority: 'normal',
          summary: '第一条最新动态',
          excerpt: 'first',
          url: 'https://x.com/thsottiaux/status/2082241164850364555'
        },
        {
          id: 'second',
          createdAt: now - 60_000,
          priority: 'reset',
          summary: '第二条重置动态',
          excerpt: 'second',
          url: 'https://x.com/thsottiaux/status/2081940052154933696'
        }
      ]
    }
    installApi(snapshot)
    render(<App />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(screen.getByText('第一条最新动态')).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(6_500)
    })
    expect(screen.getByText('第二条重置动态')).toBeInTheDocument()
    expect(screen.getByText('RESET 中文重点')).toBeInTheDocument()
  })

  it('keeps clear-day weather in the panel chip without a yellow orbital object', async () => {
    const snapshot = makeSnapshot('panel')
    snapshot.settings.weatherEnabled = true
    snapshot.settings.weatherCity = '天津'
    snapshot.weather = {
      status: 'ready',
      enabled: true,
      locationName: '天津 · 中国',
      temperatureC: 33,
      apparentTemperatureC: 37,
      weatherCode: 0,
      windKph: 7,
      isDay: true,
      observedAt: Date.now(),
      error: null
    }
    installApi(snapshot)
    const { container } = render(<App />)

    expect(await screen.findByText('33°')).toBeInTheDocument()
    expect(container.querySelector('.tide-core__orbitals--clear-day')).toBeInTheDocument()
    expect(container.querySelector('.tide-core__orbitals--clear-day .weather-atmosphere')).toBeNull()
  })

  it('updates the motion lab and exports an anonymized diagnostic report', async () => {
    const snapshot = makeSnapshot('panel')
    const api = installApi(snapshot)
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '设置' }))
    fireEvent.change(screen.getByLabelText(/水体惯性/), { target: { value: '140' } })
    expect(api.updateSettings).toHaveBeenCalledWith({ sloshIntensityPercent: 140 })

    fireEvent.click(screen.getByRole('button', { name: '选择位置并生成' }))
    await act(async () => undefined)
    expect(api.exportDiagnostics).toHaveBeenCalledTimes(1)
  })
})
