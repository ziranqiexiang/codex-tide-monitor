import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  AppSettings,
  BriefingPost,
  TiboBriefingState
} from '../../shared/types'
import type { AppLogger } from './logger'

const HANDLE = 'thsottiaux'
const FEED_URLS = [
  `https://nitter.net/${HANDLE}/rss`,
  `https://nt.vern.cc/${HANDLE}/rss`
] as const
const POLL_INTERVAL_MS = 5 * 60_000
const REQUEST_TIMEOUT_MS = 15_000

export class TiboBriefingService {
  private readonly cachePath: string
  private timer: NodeJS.Timeout | null = null
  private settings: AppSettings | null = null
  private posts: BriefingPost[] = []
  private running = false

  constructor(
    userDataPath: string,
    private readonly logger: AppLogger,
    private readonly onUpdate: (state: TiboBriefingState) => void
  ) {
    this.cachePath = join(userDataPath, 'tibo-briefing-cache.json')
  }

  async start(settings: AppSettings, _legacyToken?: string | null): Promise<void> {
    this.settings = settings
    await this.loadCache()
    await this.configure(settings)
    this.timer = setInterval(() => {
      if (this.settings?.tiboFeedEnabled) void this.refresh()
    }, POLL_INTERVAL_MS)
    this.timer.unref()
  }

  async configure(settings: AppSettings, _legacyToken?: string | null): Promise<void> {
    this.settings = settings
    if (!settings.tiboFeedEnabled) {
      this.emit({
        status: 'unavailable',
        error: null
      })
      return
    }
    await this.refresh()
  }

  async refresh(): Promise<void> {
    if (this.running || !this.settings?.tiboFeedEnabled) return
    this.running = true
    this.emit({ status: 'connecting', error: null })
    try {
      const incoming = await readPublicFeed()
      const knownIds = new Set(this.posts.map((post) => post.id))
      const newPosts = incoming.filter((post) => !knownIds.has(post.id))
      this.posts = [...newPosts, ...this.posts]
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 12)
      await this.persist()
      this.emit({
        status: 'ready',
        error: null,
        unreadCount: newPosts.length
      })
    } catch (error) {
      this.logger.warn('Tibo 简报更新失败', error)
      this.emit({
        status: this.posts.length > 0 ? 'stale' : 'unavailable',
        error: '免费公开订阅源暂时不可用，已保留最近内容。'
      })
    } finally {
      this.running = false
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private emit(
    patch: Pick<TiboBriefingState, 'status' | 'error'> &
      Partial<Pick<TiboBriefingState, 'unreadCount'>>
  ): void {
    this.onUpdate({
      status: patch.status,
      enabled: this.settings?.tiboFeedEnabled ?? false,
      credentialConfigured: false,
      posts: structuredClone(this.posts),
      unreadCount: patch.unreadCount ?? 0,
      lastCheckedAt: patch.status === 'connecting' ? null : Date.now(),
      error: patch.error
    })
  }

  private async loadCache(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.cachePath, 'utf8')) as {
        posts?: BriefingPost[]
      }
      this.posts = Array.isArray(parsed.posts)
        ? parsed.posts.filter(isCachedPost).slice(0, 12)
        : []
    } catch {
      this.posts = []
    }
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.cachePath), { recursive: true })
    const temporaryPath = `${this.cachePath}.tmp`
    await writeFile(
      temporaryPath,
      `${JSON.stringify({ posts: this.posts }, null, 2)}\n`,
      'utf8'
    )
    await rename(temporaryPath, this.cachePath)
  }
}

export function parsePublicFeed(xml: string): BriefingPost[] {
  if (!xml.includes('<rss') || xml.length > 1_000_000) {
    throw new Error('公开订阅源格式无效')
  }
  const posts = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/giu)]
    .map((match) => {
      const item = match[1] ?? ''
      const id = readXmlTag(item, 'guid').match(/\d{8,}/u)?.[0]
      const title = decodeXml(readXmlTag(item, 'title')).replace(/<[^>]+>/gu, ' ')
      const createdAt = decodeXml(readXmlTag(item, 'pubDate'))
      if (!id || !title.trim()) return null
      return summarizePost(id, title, createdAt)
    })
    .filter((post): post is BriefingPost => post !== null)
    .slice(0, 12)
  if (posts.length === 0) throw new Error('公开订阅源没有有效帖子')
  return posts
}

export function summarizePost(
  id: string,
  rawText: string,
  createdAt: string | undefined
): BriefingPost {
  const text = rawText.replace(/\s+/gu, ' ').trim()
  const lower = text.toLocaleLowerCase()
  const priority = isResetMessage(lower) ? 'reset' : 'normal'
  return {
    id,
    createdAt: createdAt && Number.isFinite(Date.parse(createdAt)) ? Date.parse(createdAt) : Date.now(),
    summary: priority === 'reset' ? summarizeResetMessage(lower) : summarizeGeneralMessage(text),
    excerpt: stripLinks(text).slice(0, 220),
    priority,
    url: `https://x.com/${HANDLE}/status/${id}`
  }
}

export function isResetMessage(text: string): boolean {
  return (
    /\b(reset|resets|resetting|quota|usage limits?|rate limits?|banked resets?)\b/iu.test(text) &&
    /\b(codex|usage|paid plans?|plus|pro|business|enterprise|limits?)\b/iu.test(text)
  )
}

function summarizeResetMessage(text: string): string {
  const future = /\b(will|going to|this evening|later today|after we)\b/iu.test(text)
  const scope = /\ball (?:paid )?plans?\b/iu.test(text)
    ? '全部付费计划'
    : /\ball (?:codex )?users?\b/iu.test(text)
      ? '全部 Codex 用户'
      : /\bweekly\b/iu.test(text)
        ? '每周额度'
        : 'Codex 使用额度'
  const banked = /\bbanked?\b/iu.test(text)
  if (future) {
    return `重置预告：Tibo 表示稍后将处理${scope}${banked ? '，并提到可储存重置' : ''}。`
  }
  return `重置消息：Tibo 宣布${scope}已重置${banked ? '，并提到可储存重置' : ''}。`
}

function summarizeGeneralMessage(text: string): string {
  const cleaned = stripLinks(text)
  const firstSentence = cleaned.split(/(?<=[.!?。！？])\s+/u)[0] ?? cleaned
  return `Tibo 更新：${firstSentence.slice(0, 120)}${firstSentence.length > 120 ? '…' : ''}`
}

function stripLinks(text: string): string {
  return text.replace(/https?:\/\/\S+/giu, '').trim()
}

async function readPublicFeed(): Promise<BriefingPost[]> {
  const failures: unknown[] = []
  for (const url of FEED_URLS) {
    try {
      return await readFeedUrl(url)
    } catch (error) {
      failures.push(error)
    }
  }
  throw new AggregateError(failures, '所有公开订阅源均不可用')
}

async function readFeedUrl(url: string): Promise<BriefingPost[]> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const { net } = await import('electron')
    const response = await net.fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        Accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8',
        'Cache-Control': 'no-cache',
        'User-Agent': 'Codex-Tide-Monitor/0.2.2'
      }
    })
    if (!response.ok) {
      throw new Error(`公开订阅源 HTTP ${response.status}`)
    }
    return parsePublicFeed(await response.text())
  } finally {
    clearTimeout(timeout)
  }
}

function readXmlTag(source: string, tag: string): string {
  const match = source.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'iu'))
  return match?.[1] ?? ''
}

function decodeXml(value: string): string {
  return value
    .replace(/^<!\[CDATA\[|\]\]>$/gu, '')
    .replace(/&#x([0-9a-f]+);/giu, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/gu, (_, decimal: string) => String.fromCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&apos;/gu, "'")
    .replace(/&quot;/gu, '"')
    .replace(/&gt;/gu, '>')
    .replace(/&lt;/gu, '<')
    .replace(/&amp;/gu, '&')
}

function isCachedPost(value: unknown): value is BriefingPost {
  if (!value || typeof value !== 'object') return false
  const post = value as Partial<BriefingPost>
  return (
    typeof post.id === 'string' &&
    typeof post.createdAt === 'number' &&
    typeof post.summary === 'string' &&
    typeof post.excerpt === 'string' &&
    (post.priority === 'reset' || post.priority === 'normal') &&
    typeof post.url === 'string' &&
    post.url.startsWith(`https://x.com/${HANDLE}/status/`)
  )
}
