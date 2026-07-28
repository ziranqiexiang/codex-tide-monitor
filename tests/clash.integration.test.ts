import { afterAll, describe, expect, it } from 'vitest'
import { ClashClient } from '../src/main/providers/clashClient'

const integrationEnabled = process.env.CLASH_MONITOR_INTEGRATION === '1'
const client = new ClashClient()

describe.skipIf(!integrationEnabled)('Clash Verge Rev 本机集成', () => {
  afterAll(async () => {
    await client.stop()
  })

  it('自动发现控制器并读取当前节点与流量', async () => {
    await client.start()
    const status = await client.getStatus()
    const traffic = client.getTrafficSnapshot()

    expect(status.status).toBe('ready')
    expect(status.selector).toBeTruthy()
    expect(status.currentNode).toBeTruthy()
    expect(status.candidateCount).toBeGreaterThan(0)
    expect(traffic.upBps).toBeGreaterThanOrEqual(0)
    expect(traffic.downBps).toBeGreaterThanOrEqual(0)
  }, 15_000)
})
