import { describe, expect, it, vi } from 'vitest'
import {
  CodexAppServer,
  compareVersions,
  getCodexExecutableCandidates,
  locateCodexExecutable,
  MINIMUM_CODEX_VERSION,
  parseCodexVersion
} from '../src/main/providers/codexAppServer'
import {
  QUOTA_STALE_AFTER_MS,
  expireQuotaState,
  markQuotaReadFailure,
  mergeQuotaStates,
  parseRateLimitsPayload,
  reconcileQuotaSnapshot
} from '../src/shared/quota'

describe('parseRateLimitsPayload', () => {
  it('识别 primary 5 小时与 secondary 每周额度', () => {
    const fetchedAt = 1_800_000_000_000
    const state = parseRateLimitsPayload(
      {
        rateLimits: {
          limitId: 'codex',
          planType: 'plus',
          primary: {
            usedPercent: 36,
            windowDurationMins: 300,
            resetsAt: 1_800_000_100
          },
          secondary: {
            usedPercent: 58,
            windowDurationMins: 10_080,
            resetsAt: 1_800_604_800
          }
        },
        rateLimitResetCredits: { availableCount: 2 }
      },
      fetchedAt
    )

    expect(state).toMatchObject({
      status: 'ready',
      planType: 'plus',
      resetCreditsAvailable: 2,
      lastUpdatedAt: fetchedAt,
      error: null
    })
    expect(state.windows).toEqual([
      expect.objectContaining({
        id: 'codex:primary:300',
        kind: 'fiveHour',
        label: '5 小时额度',
        usedPercent: 36,
        remainingPercent: 64,
        resetsAt: 1_800_000_100_000,
        stale: false
      }),
      expect.objectContaining({
        id: 'codex:secondary:10080',
        kind: 'weekly',
        label: '每周额度',
        usedPercent: 58,
        remainingPercent: 42
      })
    ])
  })

  it('优先使用多额度桶并保留自定义窗口', () => {
    const state = parseRateLimitsPayload({
      rateLimits: {
        limitId: 'compatibility-only',
        primary: { usedPercent: 99, windowDurationMins: 300 }
      },
      rateLimitsByLimitId: {
        codex: {
          limitId: 'codex',
          primary: { usedPercent: 20, windowDurationMins: 300 },
          secondary: { usedPercent: 40, windowDurationMins: 10_080 }
        },
        codex_other: {
          limitId: 'codex_other',
          limitName: '扩展池',
          primary: { usedPercent: 10, windowDurationMins: 60 }
        }
      }
    })

    expect(state.windows).toHaveLength(3)
    expect(state.windows.map((window) => window.id)).not.toContain(
      'compatibility-only:primary:300'
    )
    expect(state.windows[2]).toMatchObject({
      id: 'codex_other:primary:60',
      kind: 'custom',
      label: '扩展池 · 1 小时额度'
    })
  })

  it('跳过不完整窗口、收敛百分比并接受毫秒时间戳', () => {
    const state = parseRateLimitsPayload({
      result: {
        rateLimitsByLimitId: {
          alpha: {
            limitId: 'alpha',
            primary: {
              usedPercent: 120,
              windowDurationMins: 90,
              resetsAt: 1_800_000_000_123
            },
            secondary: { usedPercent: '12', windowDurationMins: 300 }
          },
          broken: {
            primary: { usedPercent: 10, windowDurationMins: 0 }
          }
        }
      }
    })

    expect(state.windows).toEqual([
      expect.objectContaining({
        kind: 'custom',
        label: '1.5 小时额度',
        usedPercent: 100,
        remainingPercent: 0,
        resetsAt: 1_800_000_000_123
      })
    ])
  })

  it('不把疑似账号或令牌文本带入展示字段', () => {
    const state = parseRateLimitsPayload({
      rateLimitsByLimitId: {
        'someone@example.com': {
          limitId: 'sk-sensitive-value',
          limitName: 'someone@example.com',
          planType: 'Bearer sensitive-value',
          primary: { usedPercent: 5, windowDurationMins: 45 }
        }
      }
    })

    expect(state.planType).toBeNull()
    expect(state.windows[0]?.label).toBe('45 分钟额度')
    expect(state.windows[0]?.id).not.toContain('@')
    expect(state.windows[0]?.id).not.toContain('sensitive')
  })

  it('没有可识别窗口时明确返回 unavailable', () => {
    expect(parseRateLimitsPayload({ rateLimits: { primary: null } })).toEqual({
      status: 'unavailable',
      windows: [],
      planType: null,
      resetCreditsAvailable: null,
      lastUpdatedAt: null,
      error: '未收到可识别的额度窗口'
    })
  })
})

describe('额度缓存与失效', () => {
  const fetchedAt = 2_000_000
  const fresh = parseRateLimitsPayload(
    {
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 20, windowDurationMins: 300 }
      }
    },
    fetchedAt
  )

  it('局部更新合并已有窗口，而不估算未见过的窗口', () => {
    const complete = parseRateLimitsPayload(
      {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: 20, windowDurationMins: 300 },
          secondary: { usedPercent: 30, windowDurationMins: 10_080 }
        }
      },
      fetchedAt
    )
    const update = parseRateLimitsPayload(
      {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: 45, windowDurationMins: 300 }
        }
      },
      fetchedAt + 1_000
    )

    const merged = mergeQuotaStates(complete, update)
    expect(merged.windows).toHaveLength(2)
    expect(
      merged.windows.find((window) => window.kind === 'fiveHour')?.usedPercent
    ).toBe(45)
    expect(
      merged.windows.find((window) => window.kind === 'weekly')?.usedPercent
    ).toBe(30)
  })

  it('读取失败后先保留并标记 stale', () => {
    const stale = markQuotaReadFailure(fresh, '暂时不可用', fetchedAt + 60_000)
    expect(stale.status).toBe('stale')
    expect(stale.windows[0]?.stale).toBe(true)
    expect(stale.error).toBe('暂时不可用')
  })

  it('满 30 分钟时切换为 unavailable', () => {
    const expired = markQuotaReadFailure(
      fresh,
      '连接中断',
      fetchedAt + QUOTA_STALE_AFTER_MS
    )
    expect(expired.status).toBe('unavailable')
    expect(expired.windows).toHaveLength(0)
  })

  it('定时失效函数保持新鲜数据并淘汰超时状态', () => {
    expect(expireQuotaState(fresh, fetchedAt + QUOTA_STALE_AFTER_MS - 1)).toBe(
      fresh
    )
    expect(
      expireQuotaState(fresh, fetchedAt + QUOTA_STALE_AFTER_MS).status
    ).toBe('unavailable')
    expect(
      expireQuotaState(fresh, fetchedAt + QUOTA_STALE_AFTER_MS).windows
    ).toHaveLength(0)
  })

  it('完整读取暂缺窗口时只在 30 分钟内保留其最近可信值', () => {
    const complete = parseRateLimitsPayload(
      {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: 20, windowDurationMins: 300 },
          secondary: { usedPercent: 30, windowDurationMins: 10_080 }
        }
      },
      fetchedAt
    )
    const partial = parseRateLimitsPayload(
      {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: 25, windowDurationMins: 300 }
        }
      },
      fetchedAt + 1_000
    )

    const retained = reconcileQuotaSnapshot(complete, partial, fetchedAt + 1_000)
    expect(retained.status).toBe('stale')
    expect(retained.windows).toHaveLength(2)
    expect(retained.windows.find((window) => window.kind === 'weekly')?.stale).toBe(
      true
    )

    const expired = reconcileQuotaSnapshot(
      complete,
      partial,
      fetchedAt + QUOTA_STALE_AFTER_MS
    )
    expect(expired.status).toBe('ready')
    expect(expired.windows).toHaveLength(1)
  })
})

describe('手动额度刷新恢复', () => {
  const ready = parseRateLimitsPayload({
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: 20, windowDurationMins: 300 },
      secondary: { usedPercent: 30, windowDurationMins: 10_080 }
    }
  })

  it('额度桶短暂不完整时自动短重试并恢复', async () => {
    const server = new CodexAppServer({ manualRetryDelayMs: 0 })
    const stale = {
      ...ready,
      status: 'stale' as const,
      error: '部分额度窗口暂未更新'
    }
    const refresh = vi
      .spyOn(server, 'refresh')
      .mockResolvedValueOnce(stale)
      .mockResolvedValueOnce(ready)
    const stop = vi.spyOn(server, 'stop')

    await expect(server.refreshNow()).resolves.toBe(ready)
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(stop).not.toHaveBeenCalled()
  })

  it('连接读取失败时重启额度子进程并再读一次', async () => {
    const server = new CodexAppServer({ manualRetryDelayMs: 0 })
    const unavailable = {
      ...ready,
      status: 'unavailable' as const,
      windows: [],
      error: 'Codex 未登录或额度服务暂时不可用'
    }
    const refresh = vi
      .spyOn(server, 'refresh')
      .mockResolvedValueOnce(unavailable)
      .mockResolvedValueOnce(ready)
    const stop = vi.spyOn(server, 'stop').mockResolvedValue()
    const start = vi.spyOn(server, 'start').mockResolvedValue()

    await expect(server.refreshNow()).resolves.toBe(ready)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledTimes(2)
  })
})

describe('Codex CLI 定位辅助逻辑', () => {
  it('解析并按数字比较 CLI 版本', () => {
    expect(parseCodexVersion('codex-cli 0.142.2\n')).toBe('0.142.2')
    expect(parseCodexVersion('unexpected')).toBeNull()
    expect(compareVersions('0.142.2', '0.142.2')).toBe(0)
    expect(compareVersions('0.143.0', '0.142.2')).toBe(1)
    expect(compareVersions('0.99.9', '0.142.2')).toBe(-1)
  })

  it('跳过 WindowsApps 并包含 PATH exe 与 npm 原生 vendor exe', () => {
    const candidates = getCodexExecutableCandidates({
      platform: 'win32',
      arch: 'x64',
      env: {
        PATH: 'C:\\Tools;C:\\Program Files\\WindowsApps\\OpenAI.Codex\\resources',
        APPDATA: 'C:\\Users\\tester\\AppData\\Roaming'
      }
    })

    expect(candidates).toContain('C:\\Tools\\codex.exe')
    expect(candidates.some((candidate) => /WindowsApps/iu.test(candidate))).toBe(
      false
    )
    expect(candidates).toContain(
      'C:\\Users\\tester\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe'
    )
  })
})

const integrationIt =
  process.env.CODEX_MONITOR_INTEGRATION === '1' ? it : it.skip

describe('Codex App Server 本机集成', () => {
  integrationIt(
    '定位受支持的原生 CLI 并完成额度握手',
    async () => {
      const executable = await locateCodexExecutable()
      expect(compareVersions(executable.version, MINIMUM_CODEX_VERSION)).toBeGreaterThanOrEqual(
        0
      )
      expect(executable.path).not.toMatch(/[\\/]WindowsApps[\\/]/iu)

      const server = new CodexAppServer({
        executable: executable.path,
        requestTimeoutMs: 10_000,
        initializeTimeoutMs: 15_000
      })
      try {
        await server.start()
        const state = await server.refreshNow()
        expect(['ready', 'stale', 'unavailable']).toContain(state.status)
        if (state.status === 'ready') expect(state.windows.length).toBeGreaterThan(0)
      } finally {
        await server.stop()
      }
    },
    30_000
  )
})
