import { describe, expect, it } from 'vitest'
import { manualConnectionSchema, scanModeSchema, settingsPatchSchema } from '../src/shared/schemas'

describe('settingsPatchSchema', () => {
  it('只允许明确的安全预览或深度切换模式', () => {
    expect(scanModeSchema.parse('preview')).toBe('preview')
    expect(scanModeSchema.parse('switch')).toBe('switch')
    expect(() => scanModeSchema.parse('automatic')).toThrow()
  })

  it('接受安全的部分设置', () => {
    expect(settingsPatchSchema.parse({ theme: 'dark', orbSize: 112 })).toEqual({
      theme: 'dark',
      orbSize: 112
    })
  })

  it('拒绝非 HTTP URL 与越界阈值', () => {
    expect(() => settingsPatchSchema.parse({ controllerUrl: 'file:///secret' })).toThrow()
    expect(() => settingsPatchSchema.parse({ nodeWarningScore: 101 })).toThrow()
    expect(() => settingsPatchSchema.parse({ sloshSettleMs: 4_000 })).toThrow()
    expect(() => settingsPatchSchema.parse({ weatherCity: '城'.repeat(81) })).toThrow()
  })

  it('只接受本机 Clash 控制地址并限制密钥长度', () => {
    expect(
      manualConnectionSchema.parse({
        controllerUrl: 'http://127.0.0.1:9090',
        selectorName: 'GLOBAL',
        secret: 'local-secret'
      })
    ).toEqual({
      controllerUrl: 'http://127.0.0.1:9090',
      selectorName: 'GLOBAL',
      secret: 'local-secret'
    })
    expect(() =>
      manualConnectionSchema.parse({
        controllerUrl: 'http://192.168.1.2:9090',
        selectorName: null,
        secret: null
      })
    ).toThrow()
  })
})
