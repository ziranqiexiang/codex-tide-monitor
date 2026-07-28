import { describe, expect, it } from 'vitest'

import {
  calculateJitter,
  calculateNodeScore,
  decideNodeSwitch,
  rankCandidates
} from '../src/shared/scoring'

describe('节点评分', () => {
  it('严格采用 40/25/15/10/5/5 权重', () => {
    expect(
      calculateNodeScore({
        reachability: 1,
        latencyMs: 80,
        jitterMs: 15,
        downloadMbps: 25,
        uploadMbps: 10,
        stability: 1
      })
    ).toBe(100)

    expect(
      calculateNodeScore({
        reachability: 0.5,
        latencyMs: 800,
        jitterMs: 300,
        downloadMbps: 0,
        uploadMbps: 0,
        stability: 0
      })
    ).toBe(20)
  })

  it('深测缺失指标按零分，轻探测可仅按可用指标归一化', () => {
    const input = {
      reachability: 1,
      latencyMs: 80,
      jitterMs: null,
      downloadMbps: null,
      uploadMbps: null,
      stability: 1
    }
    expect(calculateNodeScore(input)).toBe(70)
    expect(calculateNodeScore(input, { normalizeAvailable: true })).toBe(100)
  })

  it('计算样本抖动并稳定处理空样本', () => {
    expect(calculateJitter([])).toBeNull()
    expect(calculateJitter([88])).toBe(0)
    expect(calculateJitter([80, 100])).toBe(10)
  })

  it('常规切换要求至少 75 分且领先 8 分', () => {
    expect(decideNodeSwitch(82, 75).shouldSwitch).toBe(false)
    expect(decideNodeSwitch(83, 75).shouldSwitch).toBe(true)
    expect(decideNodeSwitch(74, 30).shouldSwitch).toBe(false)
  })

  it('当前节点低于 60 分时放宽领先差值但仍要求候选达 75 分', () => {
    expect(decideNodeSwitch(75, 59)).toMatchObject({
      shouldSwitch: true,
      scoreDelta: 16
    })
    expect(decideNodeSwitch(75, 75, true)).toMatchObject({
      shouldSwitch: false,
      scoreDelta: 0
    })
  })

  it('候选同分时以可达率优先，并保持确定性名称顺序', () => {
    const ranked = rankCandidates([
      { name: 'B', score: 80, reachability: 0.9 },
      { name: 'C', score: 80, reachability: 1 },
      { name: 'A', score: 80, reachability: 1 }
    ])
    expect(ranked.map((candidate) => candidate.name)).toEqual(['A', 'C', 'B'])
  })
})
