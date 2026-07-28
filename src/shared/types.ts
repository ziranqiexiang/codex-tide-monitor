export type ThemeMode = 'system' | 'light' | 'dark'
export type WindowMode = 'orb' | 'panel' | 'edge'
export type ServiceStatus = 'connecting' | 'ready' | 'stale' | 'unavailable'
export type QuotaWindowKind = 'fiveHour' | 'weekly' | 'custom'
export type HealthState = 'healthy' | 'warning' | 'critical' | 'unavailable'
export type ScanPhase = 'idle' | 'coarse' | 'deep' | 'verifying' | 'completed' | 'cancelled' | 'failed'
export type ScanMode = 'preview' | 'switch'

export interface QuotaWindow {
  id: string
  kind: QuotaWindowKind
  label: string
  usedPercent: number
  remainingPercent: number
  windowDurationMins: number
  resetsAt: number | null
  fetchedAt: number
  stale: boolean
}

export interface QuotaState {
  status: ServiceStatus
  windows: QuotaWindow[]
  planType: string | null
  resetCreditsAvailable: number | null
  lastUpdatedAt: number | null
  error: string | null
}

export interface TrafficSample {
  upBps: number
  downBps: number
  upTotalBytes: number
  downTotalBytes: number
  sampledAt: number
}

export interface NodeBenchmark {
  latencyMs: number | null
  jitterMs: number | null
  reachability: number
  downloadMbps: number | null
  uploadMbps: number | null
  score: number
  measuredAt: number
}

export interface NodeHealth {
  status: ServiceStatus
  state: HealthState
  mode: string | null
  selector: string | null
  currentNode: string | null
  candidateCount: number
  benchmark: NodeBenchmark | null
  lastProbeAt: number | null
  error: string | null
}

export interface ScanCandidate {
  name: string
  score: number
  latencyMs: number | null
  jitterMs: number | null
  reachability: number
  downloadMbps: number | null
  uploadMbps: number | null
  eligible: boolean
}

export interface ScanProgress {
  mode: ScanMode
  phase: ScanPhase
  completed: number
  total: number
  message: string
  candidates: ScanCandidate[]
  startedAt: number | null
}

export interface SwitchResult {
  mode: ScanMode
  previousNode: string | null
  targetNode: string | null
  switched: boolean
  verified: boolean
  rolledBack: boolean
  reason: string
  scoreDelta: number | null
  completedAt: number
}

export interface ProbeEndpointSettings {
  chatgpt: string
  latency: string
  download: string
  upload: string
}

export interface AppSettings {
  theme: ThemeMode
  windowMode: WindowMode
  alwaysOnTop: boolean
  autoStart: boolean
  reduceMotion: boolean
  orbSize: 80 | 96 | 112
  sloshIntensityPercent: number
  sloshSettleMs: number
  energySpeedPercent: number
  glowIntensityPercent: number
  weatherEnabled: boolean
  weatherCity: string
  tiboFeedEnabled: boolean
  quotaWarningPercent: number
  quotaCriticalPercent: number
  nodeWarningScore: number
  nodeCriticalScore: number
  controllerUrl: string | null
  selectorName: string | null
  probeEndpoints: ProbeEndpointSettings
  deepScanAcknowledged: boolean
  lastWindowBounds: { x: number; y: number; displayId: string } | null
}

export interface HistoryPoint {
  timestamp: number
  fiveHourRemaining: number | null
  weeklyRemaining: number | null
  nodeScore: number | null
  downBps: number
  upBps: number
}

export interface HistoryState {
  status: 'ready' | 'unavailable'
  rangeHours: 24
  points: HistoryPoint[]
  lastUpdatedAt: number | null
}

export interface WeatherState {
  status: ServiceStatus
  enabled: boolean
  locationName: string | null
  temperatureC: number | null
  apparentTemperatureC: number | null
  weatherCode: number | null
  windKph: number | null
  isDay: boolean | null
  observedAt: number | null
  error: string | null
}

export interface DiagnosticExportResult {
  saved: boolean
  path: string | null
}

export interface BriefingPost {
  id: string
  createdAt: number
  summary: string
  excerpt: string
  priority: 'reset' | 'normal'
  url: string
}

export interface TiboBriefingState {
  status: ServiceStatus
  enabled: boolean
  credentialConfigured: boolean
  posts: BriefingPost[]
  unreadCount: number
  lastCheckedAt: number | null
  error: string | null
}

export interface ManualConnectionInput {
  controllerUrl: string | null
  selectorName: string | null
  secret: string | null
}

export interface AppSnapshot {
  quota: QuotaState
  traffic: TrafficSample
  node: NodeHealth
  scan: ScanProgress
  lastSwitch: SwitchResult | null
  history: HistoryState
  weather: WeatherState
  tiboBriefing: TiboBriefingState
  settings: AppSettings
  windowMode: WindowMode
  appVersion: string
}

export interface CodexMonitorApi {
  getSnapshot: () => Promise<AppSnapshot>
  subscribeSnapshot: (listener: (snapshot: AppSnapshot) => void) => () => void
  subscribeOpenSettings: (listener: () => void) => () => void
  refreshQuota: () => Promise<QuotaState>
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  saveManualConnection: (input: ManualConnectionInput) => Promise<AppSettings>
  startScan: (mode: ScanMode) => Promise<{ accepted: boolean; reason?: string }>
  cancelScan: () => Promise<void>
  setWindowMode: (mode: WindowMode) => Promise<void>
  moveWindow: (screenX: number, screenY: number, offsetX: number, offsetY: number) => void
  finishWindowDrag: () => Promise<void>
  toggleAlwaysOnTop: () => Promise<boolean>
  acknowledgeDeepScan: () => Promise<void>
  exportDiagnostics: () => Promise<DiagnosticExportResult>
  refreshTiboBriefing: () => Promise<void>
  openExternal: (url: string) => Promise<void>
  quit: () => Promise<void>
}
