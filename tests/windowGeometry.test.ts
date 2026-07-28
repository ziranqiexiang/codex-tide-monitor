import { describe, expect, it } from 'vitest'
import { clampWindowToWorkArea, snapWindowToNearbyEdge } from '../src/shared/windowGeometry'

const workArea = { x: 100, y: -50, width: 1440, height: 900 }

describe('window geometry', () => {
  it('把离屏窗口夹回当前显示器', () => {
    expect(
      clampWindowToWorkArea({ x: 1600, y: -200, width: 112, height: 112 }, workArea)
    ).toEqual({ x: 1428, y: -50 })
  })

  it('靠近右边缘时吸附并保持纵向可见', () => {
    expect(
      snapWindowToNearbyEdge({ x: 1402, y: 900, width: 112, height: 112 }, workArea)
    ).toEqual({ x: 1420, y: 730 })
  })

  it('远离边缘时保留自由摆放位置', () => {
    expect(
      snapWindowToNearbyEdge({ x: 760, y: 310, width: 112, height: 112 }, workArea)
    ).toEqual({ x: 760, y: 310 })
  })
})
