export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

export function clampWindowToWorkArea(bounds: Bounds, workArea: Bounds): Point {
  return {
    x: Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - bounds.width)),
    y: Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - bounds.height))
  }
}

export function snapWindowToNearbyEdge(
  bounds: Bounds,
  workArea: Bounds,
  snapDistance = 32,
  margin = 8
): Point {
  const leftX = workArea.x + margin
  const rightX = workArea.x + workArea.width - bounds.width - margin
  const clamped = clampWindowToWorkArea(bounds, workArea)
  const leftDistance = Math.abs(clamped.x - leftX)
  const rightDistance = Math.abs(clamped.x - rightX)
  const nearestDistance = Math.min(leftDistance, rightDistance)
  const x =
    nearestDistance <= snapDistance
      ? leftDistance <= rightDistance
        ? leftX
        : rightX
      : clamped.x
  const y = Math.max(
    workArea.y + margin,
    Math.min(clamped.y, workArea.y + workArea.height - bounds.height - margin)
  )
  return { x, y }
}
