import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createInitialSnapshot, preserveRecentNode } from '../src/main/appState'
import { buildDiagnosticReport } from '../src/main/services/diagnosticReport'
import { HistoryStore } from '../src/main/services/historyStore'
import type { AppLogger } from '../src/main/services/logger'
import { DEFAULT_SETTINGS } from '../src/main/services/settingsStore'
import {
  isResetMessage,
  localizeBriefingPosts,
  mergeBriefingPosts,
  parsePublicFeed,
  parseTranslationResponse,
  summarizePost
} from '../src/main/services/tiboBriefingService'
import { WeatherService } from '../src/main/services/weatherService'
import type { WeatherState } from '../src/shared/types'

const temporaryPaths: string[] = []
const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn()
} as unknown as AppLogger

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  )
})

describe('Clash 最近节点状态', () => {
  it('短暂重连时保留最近节点并标记缓存，超过五分钟才清空', () => {
    const now = Date.now()
    const snapshot = createInitialSnapshot(DEFAULT_SETTINGS, '0.3.1')
    const previous = {
      ...snapshot.node,
      status: 'ready' as const,
      state: 'healthy' as const,
      selector: '节点选择',
      currentNode: '节点 A',
      candidateCount: 33,
      benchmark: {
        latencyMs: 80,
        jitterMs: null,
        reachability: 1,
        downloadMbps: null,
        uploadMbps: null,
        score: 88,
        measuredAt: now - 5_000
      },
      lastProbeAt: now - 5_000
    }
    const unavailable = {
      ...snapshot.node,
      status: 'unavailable' as const,
      error: '控制器正在重连',
      lastProbeAt: now
    }

    expect(preserveRecentNode(previous, unavailable, now)).toMatchObject({
      status: 'stale',
      currentNode: '节点 A',
      selector: '节点选择',
      error: '控制器正在重连'
    })
    expect(preserveRecentNode(previous, unavailable, now + 6 * 60_000).currentNode).toBeNull()
  })
})

describe('24 小时本机历史', () => {
  it('按分钟合并样本并忽略过期数据', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'codex-tide-history-'))
    temporaryPaths.push(directory)
    const history = new HistoryStore(directory, logger)
    await history.load()
    const snapshot = createInitialSnapshot(DEFAULT_SETTINGS, '0.2.0')
    snapshot.quota.windows = [
      {
        id: 'five-hour',
        kind: 'fiveHour',
        label: '5 小时',
        usedPercent: 20,
        remainingPercent: 80,
        windowDurationMins: 300,
        resetsAt: null,
        fetchedAt: Date.now(),
        stale: false
      }
    ]
    snapshot.traffic.downBps = 2_048

    const now = Math.floor(Date.now() / 60_000) * 60_000 + 1_000
    history.append(snapshot, now)
    snapshot.traffic.downBps = 4_096
    history.append(snapshot, now + 20_000)
    history.append(snapshot, now + 61_000)
    await history.flush()

    const state = history.get()
    expect(state.points).toHaveLength(2)
    expect(state.points[0]?.downBps).toBe(4_096)
    expect(state.points[0]?.fiveHourRemaining).toBe(80)
  })
})

describe('天气系统', () => {
  it('只根据手动城市解析当前位置天气', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [
              {
                name: '成都',
                admin1: '四川',
                country: '中国',
                latitude: 30.67,
                longitude: 104.07
              }
            ]
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            current: {
              time: '2026-07-28T15:00',
              temperature_2m: 31.2,
              apparent_temperature: 35.4,
              weather_code: 2,
              wind_speed_10m: 8.1,
              is_day: 1
            }
          }),
          { status: 200 }
        )
      )

    const updates: WeatherState[] = []
    const service = new WeatherService(logger, (state) => updates.push(state))
    await service.configure(
      { ...DEFAULT_SETTINGS, weatherEnabled: true, weatherCity: '成都' },
      true
    )

    expect(updates.at(-1)).toMatchObject({
      status: 'ready',
      locationName: '成都 · 四川 · 中国',
      temperatureC: 31.2,
      weatherCode: 2
    })
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  })
})

describe('Tibo 重置简报', () => {
  it('优先识别并生成中文重置摘要', () => {
    const text = 'Codex usage limits have now been reset across all paid plans. Enjoy the weekend!'
    expect(isResetMessage(text)).toBe(true)
    expect(summarizePost('123', text, '2026-07-28T08:00:00Z')).toMatchObject({
      priority: 'reset',
      summary: '重置消息：Tibo 宣布全部付费计划已重置。',
      url: 'https://x.com/thsottiaux/status/123'
    })
  })

  it('无需凭据即可解析公开 RSS，并把来源链接归一到 X', () => {
    const posts = parsePublicFeed(`<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel><item>
        <title>Back at the laptop. The usage limits have been reset for all paid users of Codex.</title>
        <pubDate>Tue, 28 Jul 2026 03:09:23 GMT</pubDate>
        <guid isPermaLink="false">2081940052154933696</guid>
      </item></channel></rss>`)

    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({
      id: '2081940052154933696',
      priority: 'reset',
      url: 'https://x.com/thsottiaux/status/2081940052154933696'
    })
  })

  it('拒绝只有空壳、没有有效帖子的公开订阅源', () => {
    expect(() =>
      parsePublicFeed('<?xml version="1.0"?><rss><channel></channel></rss>')
    ).toThrow('没有有效帖子')
  })

  it('合并多个公开源并始终按真实发布时间展示最新动态', () => {
    const olderReset = summarizePost(
      '2081940052154933696',
      'Codex usage limits have now been reset across all paid plans.',
      '2026-07-28T03:09:23Z'
    )
    const latestGeneral = summarizePost(
      '2082241164850364555',
      'More opensource goodness. We have released a new security CLI.',
      '2026-07-28T23:05:54Z'
    )

    expect(mergeBriefingPosts([olderReset, latestGeneral, olderReset])).toEqual([
      latestGeneral,
      olderReset
    ])
  })

  it('普通动态首句过短时会连带后文生成完整摘要', () => {
    const post = summarizePost(
      '2081979033261412537',
      'Update. I have decided to take a break from x to recharge a bit. See you tomorrow.',
      'Tue, 28 Jul 2026 23:04:17 GMT'
    )

    expect(post.summary).toBe(
      'Update. I have decided to take a break from x to recharge a bit.'
    )
    expect(post.summary).not.toContain('Tibo 更新：')
    expect(post.excerpt).toContain('See you tomorrow.')
  })

  it('把普通动态翻译成中文并替换旧的占位摘要', async () => {
    const post = summarizePost(
      '2081979033261412537',
      'Update. I have decided to take a break from x to recharge a bit.',
      'Tue, 28 Jul 2026 23:04:17 GMT'
    )
    const translate = vi.fn().mockResolvedValue(
      '更多开源的优点。我们会修复您的安全漏洞……'
    )
    const localized = await localizeBriefingPosts(
      [post],
      [{ ...post, summary: 'Tibo 更新：Update.' }],
      translate
    )

    expect(translate).toHaveBeenCalledOnce()
    expect(localized[0]?.summary).toBe('更多开源成果。我们会修复代码中的安全漏洞…')
    expect(localized[0]?.excerpt).toBe(post.excerpt)
  })

  it('合并免费翻译响应中的多段中文', () => {
    expect(
      parseTranslationResponse(
        '[[["更多开源成果。","More opensource goodness."],["我们刚发布了新的工具。","We just released a new tool."]],null,"en"]'
      )
    ).toBe('更多开源成果。我们刚发布了新的工具。')
  })
})

describe('脱敏诊断报告', () => {
  it('不写入节点原名、城市或控制器地址', () => {
    const snapshot = createInitialSnapshot(
      {
        ...DEFAULT_SETTINGS,
        weatherEnabled: true,
        weatherCity: '成都',
        controllerUrl: 'http://127.0.0.1:9090',
        selectorName: '我的机场'
      },
      '0.2.0'
    )
    snapshot.node.currentNode = '私人-日本节点'
    snapshot.node.selector = '我的机场'
    snapshot.node.error = 'controller http://127.0.0.1:9090 secret=very-secret'

    const report = buildDiagnosticReport(snapshot, {
      processCount: 3,
      totalWorkingSetKb: 200 * 1_024
    })
    expect(report).toContain('sha256:')
    expect(report).not.toContain('私人-日本节点')
    expect(report).not.toContain('成都')
    expect(report).not.toContain('127.0.0.1')
    expect(report).not.toContain('very-secret')
  })
})
