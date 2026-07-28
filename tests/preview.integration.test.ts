import { afterAll, describe, expect, it } from 'vitest'
import { ClashClient } from '../src/main/providers/clashClient'
import { NodeScanner } from '../src/main/providers/nodeScanner'
import { DEFAULT_SETTINGS } from '../src/main/services/settingsStore'

const integrationEnabled = process.env.CLASH_PREVIEW_INTEGRATION === '1'
const client = new ClashClient()

describe.skipIf(!integrationEnabled)('Clash 安全预览实机集成', () => {
  afterAll(async () => {
    await client.stop()
  })

  it('在 20 秒内完成且前后节点完全一致', async () => {
    await client.start()
    const before = await client.getProxyCatalog()
    const scanner = new NodeScanner(client)
    const startedAt = Date.now()
    const result = await scanner.start(
      { ...DEFAULT_SETTINGS, deepScanAcknowledged: false },
      undefined,
      'preview'
    )
    const elapsedMs = Date.now() - startedAt
    const after = await client.getProxyCatalog()

    expect(result.mode).toBe('preview')
    expect(result.reason).toContain('仅测速完成')
    expect(result.switched).toBe(false)
    expect(result.rolledBack).toBe(false)
    expect(after.selector).toBe(before.selector)
    expect(after.currentNode).toBe(before.currentNode)
    expect(elapsedMs).toBeLessThan(20_000)
  }, 30_000)
})
