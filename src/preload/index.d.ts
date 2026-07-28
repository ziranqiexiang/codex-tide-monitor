import type { CodexMonitorApi } from '../shared/types'

declare global {
  interface Window {
    codexMonitor: CodexMonitorApi
  }
}

export {}
