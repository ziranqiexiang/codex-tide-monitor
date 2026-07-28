import { useCallback, useEffect, useRef } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'

interface SloshState {
  angle: number
  x: number
  y: number
}

interface DragSession extends SloshState {
  pointerId: number
  startX: number
  startY: number
  offsetX: number
  offsetY: number
  lastX: number
  lastY: number
  lastTime: number
  moved: boolean
}

export interface WindowDragHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value))
}

function applySlosh({ angle, x, y }: SloshState): void {
  const root = document.documentElement
  root.style.setProperty('--slosh-angle', `${angle.toFixed(2)}deg`)
  root.style.setProperty('--slosh-x', `${x.toFixed(2)}px`)
  root.style.setProperty('--slosh-y', `${y.toFixed(2)}px`)
}

function reducedMotionEnabled(): boolean {
  return (
    document.documentElement.dataset.motion === 'reduced' ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  )
}

function rootNumber(name: string, fallback: number): number {
  const value = Number.parseFloat(
    document.documentElement.style.getPropertyValue(name) ||
      getComputedStyle(document.documentElement).getPropertyValue(name)
  )
  return Number.isFinite(value) ? value : fallback
}

export function useWindowDrag(): {
  dragHandlers: WindowDragHandlers
  consumeDragClick: () => boolean
} {
  const sessionRef = useRef<DragSession | null>(null)
  const suppressClickRef = useRef(false)
  const settleFrameRef = useRef<number | null>(null)

  const cancelSettling = useCallback(() => {
    if (settleFrameRef.current !== null) cancelAnimationFrame(settleFrameRef.current)
    settleFrameRef.current = null
  }, [])

  const settleWater = useCallback(
    (initial: SloshState) => {
      cancelSettling()
      const root = document.documentElement
      if (
        reducedMotionEnabled() ||
        (Math.abs(initial.angle) < 0.05 && Math.abs(initial.x) < 0.05 && Math.abs(initial.y) < 0.05)
      ) {
        applySlosh({ angle: 0, x: 0, y: 0 })
        delete root.dataset.dragging
        return
      }

      root.dataset.dragging = 'settling'
      const startedAt = performance.now()
      const durationMs = clamp(rootNumber('--slosh-settle-ms', 1_350), 500, 2_400)

      const tick = (now: number): void => {
        const elapsedSeconds = (now - startedAt) / 1_000
        const progress = Math.min(1, (now - startedAt) / durationMs)
        const decay = Math.exp(-3.15 * elapsedSeconds)
        const lateralWave = Math.cos(elapsedSeconds * 13.2)
        const verticalWave = Math.sin(elapsedSeconds * 15.5)

        applySlosh({
          angle: initial.angle * decay * lateralWave,
          x: initial.x * decay * Math.cos(elapsedSeconds * 11.4),
          y: initial.y * decay * verticalWave
        })

        if (progress < 1) {
          settleFrameRef.current = requestAnimationFrame(tick)
        } else {
          applySlosh({ angle: 0, x: 0, y: 0 })
          delete root.dataset.dragging
          settleFrameRef.current = null
        }
      }

      settleFrameRef.current = requestAnimationFrame(tick)
    },
    [cancelSettling]
  )

  useEffect(
    () => () => {
      cancelSettling()
      applySlosh({ angle: 0, x: 0, y: 0 })
      delete document.documentElement.dataset.dragging
    },
    [cancelSettling]
  )

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return
      cancelSettling()
      document.documentElement.dataset.dragging = 'true'
      applySlosh({ angle: 0, x: 0, y: 0 })
      sessionRef.current = {
        pointerId: event.pointerId,
        startX: event.screenX,
        startY: event.screenY,
        offsetX: event.clientX,
        offsetY: event.clientY,
        lastX: event.screenX,
        lastY: event.screenY,
        lastTime: event.timeStamp,
        angle: 0,
        x: 0,
        y: 0,
        moved: false
      }
      event.currentTarget.setPointerCapture?.(event.pointerId)
    },
    [cancelSettling]
  )

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const session = sessionRef.current
    if (!session || session.pointerId !== event.pointerId) return
    const distance = Math.hypot(event.screenX - session.startX, event.screenY - session.startY)
    if (distance < 5 && !session.moved) return

    const elapsed = Math.max(8, event.timeStamp - session.lastTime)
    const velocityX = (event.screenX - session.lastX) / elapsed
    const velocityY = (event.screenY - session.lastY) / elapsed
    const intensity = clamp(rootNumber('--slosh-intensity', 1), 0.3, 1.8)
    const next: SloshState = {
      angle:
        session.angle * 0.42 +
        clamp(velocityX * 9.2 * intensity, -8.5 * intensity, 8.5 * intensity) * 0.58,
      x:
        session.x * 0.45 +
        clamp(-velocityX * 5.4 * intensity, -5.5 * intensity, 5.5 * intensity) * 0.55,
      y:
        session.y * 0.4 +
        clamp(-velocityY * 3.8 * intensity, -3.8 * intensity, 3.8 * intensity) * 0.6
    }

    Object.assign(session, next, {
      lastX: event.screenX,
      lastY: event.screenY,
      lastTime: event.timeStamp,
      moved: true
    })
    applySlosh(next)
    suppressClickRef.current = true
    void window.codexMonitor.moveWindow(
      event.screenX,
      event.screenY,
      session.offsetX,
      session.offsetY
    )
  }, [])

  const finish = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = sessionRef.current
      if (!session || session.pointerId !== event.pointerId) return
      suppressClickRef.current = session.moved
      sessionRef.current = null
      event.currentTarget.releasePointerCapture?.(event.pointerId)
      settleWater(session)
      void window.codexMonitor.finishWindowDrag()
    },
    [settleWater]
  )

  const consumeDragClick = useCallback(() => {
    const shouldSuppress = suppressClickRef.current
    suppressClickRef.current = false
    return shouldSuppress
  }, [])

  return {
    dragHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish
    },
    consumeDragClick
  }
}
