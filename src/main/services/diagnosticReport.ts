import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { app, dialog } from 'electron'
import type {
  AppSnapshot,
  DiagnosticExportResult,
  HistoryPoint
} from '../../shared/types'

export async function exportDiagnosticReport(
  snapshot: AppSnapshot
): Promise<DiagnosticExportResult> {
  const date = new Date()
  const stamp = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
    '-',
    String(date.getHours()).padStart(2, '0'),
    String(date.getMinutes()).padStart(2, '0')
  ].join('')
  const result = await dialog.showSaveDialog({
    title: '保存脱敏诊断报告',
    defaultPath: `Codex余量监控-诊断-${stamp}.md`,
    filters: [{ name: 'Markdown 文档', extensions: ['md'] }]
  })
  if (result.canceled || !result.filePath) return { saved: false, path: null }
  await mkdir(dirname(result.filePath), { recursive: true })
  const metrics = app.getAppMetrics()
  await writeFile(
    result.filePath,
    buildDiagnosticReport(snapshot, {
      processCount: metrics.length,
      totalWorkingSetKb: metrics.reduce(
        (sum, metric) => sum + (metric.memory?.workingSetSize ?? 0),
        0
      )
    }),
    'utf8'
  )
  return { saved: true, path: result.filePath }
}

export function buildDiagnosticReport(
  snapshot: AppSnapshot,
  runtime: { processCount: number; totalWorkingSetKb: number } = {
    processCount: 0,
    totalWorkingSetKb: 0
  }
): string {
  const history = summarizeHistory(snapshot.history.points)
  const nodeId = snapshot.node.currentNode ? anonymize(snapshot.node.currentNode) : '无'
  const selectorId = snapshot.node.selector ? anonymize(snapshot.node.selector) : '无'
  const quotaError = sanitizeMessage(snapshot.quota.error)
  const nodeError = sanitizeMessage(snapshot.node.error)
  const weatherError = sanitizeMessage(snapshot.weather.error)

  return `# Codex 余量监控 · 脱敏诊断报告

生成时间：${new Date().toISOString()}

## 应用与系统

- 应用版本：${snapshot.appVersion}
- 平台：${process.platform} ${process.arch}
- Electron：${process.versions.electron ?? '未知'}
- Node.js：${process.versions.node}
- 进程数：${runtime.processCount}
- 工作集总计：${Math.round(runtime.totalWorkingSetKb / 1_024)} MB

## 服务状态

- Codex 额度：${snapshot.quota.status}
- 额度窗口数：${snapshot.quota.windows.length}
- Clash 节点：${snapshot.node.status}
- 当前节点匿名标识：${nodeId}
- 选择器匿名标识：${selectorId}
- 候选数量：${snapshot.node.candidateCount}
- 健康分：${snapshot.node.benchmark?.score ?? '无'}
- 天气功能：${snapshot.settings.weatherEnabled ? '已启用' : '未启用'}
- 天气状态：${snapshot.weather.status}

## 最近 24 小时摘要

- 本机样本数：${snapshot.history.points.length}
- 5 小时额度范围：${formatRange(history.fiveHour)}
- 每周额度范围：${formatRange(history.weekly)}
- 节点健康分范围：${formatRange(history.nodeScore)}
- 下载峰值：${formatRate(history.peakDown)}
- 上传峰值：${formatRate(history.peakUp)}

## 界面与动效设置

- 主题：${snapshot.settings.theme}
- 窗口状态：${snapshot.windowMode}
- 始终置顶：${snapshot.settings.alwaysOnTop}
- 开机自启：${snapshot.settings.autoStart}
- 减弱动画：${snapshot.settings.reduceMotion}
- 水体惯性：${snapshot.settings.sloshIntensityPercent}%
- 回稳时间：${snapshot.settings.sloshSettleMs} ms
- 能量流速：${snapshot.settings.energySpeedPercent}%
- 光晕强度：${snapshot.settings.glowIntensityPercent}%

## 已脱敏错误

- Codex：${quotaError ?? '无'}
- Clash：${nodeError ?? '无'}
- 天气：${weatherError ?? '无'}

---

隐私说明：本报告不包含 Clash 密钥、订阅地址、控制器地址、节点原名、选择器原名、天气城市、Codex 登录信息或完整日志。
`
}

function anonymize(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex').slice(0, 10)}`
}

function sanitizeMessage(message: string | null): string | null {
  if (!message) return null
  return message
    .replace(/https?:\/\/[^\s)]+/giu, '[链接已隐藏]')
    .replace(/[a-z]:\\[^\r\n]*/giu, '[本机路径已隐藏]')
    .replace(/(?:secret|token|password|key)\s*[:=]\s*[^\s,;]+/giu, '$1=[已隐藏]')
    .slice(0, 240)
}

function summarizeHistory(points: HistoryPoint[]): {
  fiveHour: number[]
  weekly: number[]
  nodeScore: number[]
  peakDown: number
  peakUp: number
} {
  return {
    fiveHour: points.flatMap((point) =>
      point.fiveHourRemaining === null ? [] : [point.fiveHourRemaining]
    ),
    weekly: points.flatMap((point) =>
      point.weeklyRemaining === null ? [] : [point.weeklyRemaining]
    ),
    nodeScore: points.flatMap((point) => (point.nodeScore === null ? [] : [point.nodeScore])),
    peakDown: Math.max(0, ...points.map((point) => point.downBps)),
    peakUp: Math.max(0, ...points.map((point) => point.upBps))
  }
}

function formatRange(values: number[]): string {
  if (values.length === 0) return '无可信样本'
  return `${Math.round(Math.min(...values))}%–${Math.round(Math.max(...values))}%`
}

function formatRate(bytesPerSecond: number): string {
  if (bytesPerSecond < 1_024) return `${Math.round(bytesPerSecond)} B/s`
  if (bytesPerSecond < 1_048_576) return `${(bytesPerSecond / 1_024).toFixed(1)} KB/s`
  return `${(bytesPerSecond / 1_048_576).toFixed(1)} MB/s`
}
