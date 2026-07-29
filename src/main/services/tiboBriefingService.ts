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
const POLL_INTERVAL_MS = 3 * 60_000
const REQUEST_TIMEOUT_MS = 15_000
const TRANSLATION_TIMEOUT_MS = 10_000
const TRANSLATION_CONCURRENCY = 3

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
      const incoming = await localizeBriefingPosts(await readPublicFeed(), this.posts)
      const knownIds = new Set(this.posts.map((post) => post.id))
      const newPosts = incoming.filter((post) => !knownIds.has(post.id))
      this.posts = mergeBriefingPosts([...incoming, ...this.posts])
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
  const sentences = cleaned.match(/[^.!?。！？]+[.!?。！？]?/gu) ?? [cleaned]
  let summary = sentences[0]?.trim() ?? cleaned

  for (const sentence of sentences.slice(1)) {
    if (summary.length >= 56) break
    summary = `${summary} ${sentence.trim()}`.trim()
  }

  return `${summary.slice(0, 140)}${summary.length > 140 ? '…' : ''}`
}

function stripLinks(text: string): string {
  return text.replace(/https?:\/\/\S+/giu, '').trim()
}

async function readPublicFeed(): Promise<BriefingPost[]> {
  const results = await Promise.allSettled(FEED_URLS.map((url) => readFeedUrl(url)))
  const posts = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
  if (posts.length === 0) {
    throw new AggregateError(
      results
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map((result) => result.reason),
      '所有公开订阅源均不可用'
    )
  }
  return mergeBriefingPosts(posts)
}

export async function localizeBriefingPosts(
  posts: BriefingPost[],
  cachedPosts: BriefingPost[],
  translate: (text: string) => Promise<string> = translateToChinese
): Promise<BriefingPost[]> {
  const cachedById = new Map(cachedPosts.map((post) => [post.id, post]))
  const localized = [...posts]
  let nextIndex = 0

  const workers = Array.from(
    { length: Math.min(TRANSLATION_CONCURRENCY, localized.length) },
    async () => {
      while (nextIndex < localized.length) {
        const index = nextIndex
        nextIndex += 1
        const post = localized[index]
        if (!post || post.priority === 'reset') continue

        const cached = cachedById.get(post.id)
        if (
          cached?.excerpt === post.excerpt &&
          hasChineseContent(cached.summary)
        ) {
          localized[index] = { ...post, summary: polishChineseTranslation(cached.summary) }
          continue
        }

        try {
          const translated = polishChineseTranslation(await translate(post.summary))
          localized[index] = {
            ...post,
            summary: hasChineseContent(translated)
              ? translated
              : `中文翻译暂不可用：${post.summary}`
          }
        } catch {
          localized[index] = {
            ...post,
            summary: cached && hasChineseContent(cached.summary)
              ? polishChineseTranslation(cached.summary)
              : `中文翻译暂不可用：${post.summary}`
          }
        }
      }
    }
  )

  await Promise.all(workers)
  return localized
}

async function translateToChinese(text: string): Promise<string> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), TRANSLATION_TIMEOUT_MS)
  try {
    const { net } = await import('electron')
    const params = new URLSearchParams({
      client: 'gtx',
      sl: 'en',
      tl: 'zh-CN',
      dt: 't',
      q: text
    })
    const response = await net.fetch(
      `https://translate.googleapis.com/translate_a/single?${params.toString()}`,
      {
        signal: controller.signal,
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Cache-Control': 'no-cache',
          'User-Agent': 'Codex-Tide-Monitor/0.4.4'
        }
      }
    )
    if (!response.ok) throw new Error(`免费翻译服务 HTTP ${response.status}`)
    return parseTranslationResponse(await response.text())
  } finally {
    clearTimeout(timeout)
  }
}

export function parseTranslationResponse(payload: string): string {
  const parsed = JSON.parse(payload) as unknown
  if (!Array.isArray(parsed) || !Array.isArray(parsed[0])) {
    throw new Error('免费翻译服务返回格式无效')
  }
  const translated = parsed[0]
    .map((segment) => (Array.isArray(segment) && typeof segment[0] === 'string' ? segment[0] : ''))
    .join('')
    .trim()
  if (!translated) throw new Error('免费翻译服务没有返回内容')
  return translated
}

function hasChineseContent(text: string): boolean {
  const withoutLabel = text.replace(/^Tibo 更新[:：]\s*/iu, '')
  return /[\u3400-\u9fff]/u.test(withoutLabel)
}

function polishChineseTranslation(text: string): string {
  return text
    .replace(/\s+/gu, ' ')
    .replace(/更多开源的优点/gu, '更多开源成果')
    .replace(/您的安全漏洞/gu, '代码中的安全漏洞')
    .replace(/离开x/giu, '离开 X')
    .replace(/休息一下，充电一下/gu, '休息充电')
    .replace(/…{2,}/gu, '…')
    .trim()
}

async function readFeedUrl(url: string): Promise<BriefingPost[]> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const { net } = await import('electron')
    const requestUrl = `${url}?refresh=${Date.now()}`
    const response = await net.fetch(requestUrl, {
      signal: controller.signal,
      redirect: 'follow',
      cache: 'no-store',
      headers: {
        Accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8',
        'Cache-Control': 'no-cache, no-store',
        Pragma: 'no-cache',
        'User-Agent': 'Codex-Tide-Monitor/0.4.4'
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

export function mergeBriefingPosts(posts: BriefingPost[]): BriefingPost[] {
  const unique = new Map<string, BriefingPost>()
  for (const post of posts) {
    const existing = unique.get(post.id)
    if (!existing || post.createdAt > existing.createdAt) unique.set(post.id, post)
  }
  return [...unique.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 12)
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
