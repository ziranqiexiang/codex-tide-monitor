import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

type LogLevel = 'INFO' | 'WARN' | 'ERROR'

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(authorization\s*[:=]\s*bearer\s+)[^\s"']+/gi, '$1[REDACTED]'],
  [/(secret|token|password|subscription)(\s*[:=]\s*)[^\s,;"']+/gi, '$1$2[REDACTED]'],
  [/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@']
]

export function sanitizeLogValue(value: unknown): string {
  let text: string
  if (value instanceof Error) {
    text = `${value.name}: ${value.message}`
  } else if (typeof value === 'string') {
    text = value
  } else {
    try {
      text = JSON.stringify(value)
    } catch {
      text = String(value)
    }
  }
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement)
  }
  return text
}

export class AppLogger {
  readonly logPath: string

  constructor(userDataPath: string) {
    this.logPath = join(userDataPath, 'logs', 'app.log')
  }

  info(message: string, detail?: unknown): void {
    void this.write('INFO', message, detail)
  }

  warn(message: string, detail?: unknown): void {
    void this.write('WARN', message, detail)
  }

  error(message: string, detail?: unknown): void {
    void this.write('ERROR', message, detail)
  }

  private async write(level: LogLevel, message: string, detail?: unknown): Promise<void> {
    try {
      await mkdir(dirname(this.logPath), { recursive: true })
      await this.rotateIfNeeded()
      const suffix = detail === undefined ? '' : ` ${sanitizeLogValue(detail)}`
      const line = `${new Date().toISOString()} [${level}] ${sanitizeLogValue(message)}${suffix}\n`
      await appendFile(this.logPath, line, 'utf8')
    } catch {
      // Logging must never make the monitor fail.
    }
  }

  private async rotateIfNeeded(): Promise<void> {
    try {
      const current = await stat(this.logPath)
      if (current.size >= 5 * 1024 * 1024) {
        await rename(this.logPath, `${this.logPath}.1`).catch(() => undefined)
      }
    } catch {
      // The file does not exist yet.
    }
  }
}
