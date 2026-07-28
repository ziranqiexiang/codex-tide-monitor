import { z } from 'zod'
import type { AppSettings, WeatherState } from '../../shared/types'
import type { AppLogger } from './logger'

const REFRESH_INTERVAL_MS = 30 * 60 * 1_000
const REQUEST_TIMEOUT_MS = 8_000

const geocodingSchema = z.object({
  results: z
    .array(
      z.object({
        name: z.string(),
        latitude: z.number(),
        longitude: z.number(),
        country: z.string().optional(),
        admin1: z.string().optional()
      })
    )
    .optional()
})

const forecastSchema = z.object({
  current: z.object({
    time: z.string(),
    temperature_2m: z.number(),
    apparent_temperature: z.number(),
    weather_code: z.number(),
    wind_speed_10m: z.number(),
    is_day: z.number()
  })
})

export class WeatherService {
  private timer: NodeJS.Timeout | null = null
  private signature = ''
  private settings: AppSettings | null = null

  constructor(
    private readonly logger: AppLogger,
    private readonly onUpdate: (weather: WeatherState) => void
  ) {}

  start(settings: AppSettings): void {
    this.settings = settings
    void this.configure(settings, true)
    this.timer = setInterval(() => {
      if (this.settings?.weatherEnabled) void this.refresh(this.settings)
    }, REFRESH_INTERVAL_MS)
    this.timer.unref()
  }

  async configure(settings: AppSettings, force = false): Promise<void> {
    this.settings = settings
    const signature = `${settings.weatherEnabled}:${settings.weatherCity.trim()}`
    if (!force && signature === this.signature) return
    this.signature = signature
    if (!settings.weatherEnabled) {
      this.onUpdate(emptyWeather(false))
      return
    }
    if (settings.weatherCity.trim().length < 2) {
      this.onUpdate({
        ...emptyWeather(true),
        error: '请输入至少两个字的城市名称。'
      })
      return
    }
    await this.refresh(settings)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async refresh(settings: AppSettings): Promise<void> {
    this.onUpdate({
      ...emptyWeather(true),
      status: 'connecting'
    })
    try {
      const location = await resolveLocation(settings.weatherCity)
      const weather = await readCurrentWeather(location.latitude, location.longitude)
      const locationName = [location.name, location.admin1, location.country]
        .filter((value, index, values) => value && values.indexOf(value) === index)
        .join(' · ')
      this.onUpdate({
        status: 'ready',
        enabled: true,
        locationName,
        temperatureC: weather.temperature_2m,
        apparentTemperatureC: weather.apparent_temperature,
        weatherCode: weather.weather_code,
        windKph: weather.wind_speed_10m,
        isDay: weather.is_day === 1,
        observedAt: Number.isFinite(Date.parse(weather.time)) ? Date.parse(weather.time) : Date.now(),
        error: null
      })
    } catch (error) {
      this.logger.warn('天气信息暂时不可用', error)
      this.onUpdate({
        ...emptyWeather(true),
        error: error instanceof Error ? error.message : '天气信息暂时不可用。'
      })
    }
  }
}

export function emptyWeather(enabled: boolean): WeatherState {
  return {
    status: 'unavailable',
    enabled,
    locationName: null,
    temperatureC: null,
    apparentTemperatureC: null,
    weatherCode: null,
    windKph: null,
    isDay: null,
    observedAt: null,
    error: null
  }
}

async function resolveLocation(city: string): Promise<{
  name: string
  latitude: number
  longitude: number
  country: string | undefined
  admin1: string | undefined
}> {
  const url = new URL('https://geocoding-api.open-meteo.com/v1/search')
  url.searchParams.set('name', city.trim())
  url.searchParams.set('count', '1')
  url.searchParams.set('language', 'zh')
  url.searchParams.set('format', 'json')
  const response = await fetchWithTimeout(url)
  const parsed = geocodingSchema.parse(await response.json())
  const location = parsed.results?.[0]
  if (!location) throw new Error('没有找到这个城市，请尝试“城市 + 省份/国家”。')
  return {
    name: location.name,
    latitude: location.latitude,
    longitude: location.longitude,
    country: location.country,
    admin1: location.admin1
  }
}

async function readCurrentWeather(
  latitude: number,
  longitude: number
): Promise<z.infer<typeof forecastSchema>['current']> {
  const url = new URL('https://api.open-meteo.com/v1/forecast')
  url.searchParams.set('latitude', String(latitude))
  url.searchParams.set('longitude', String(longitude))
  url.searchParams.set(
    'current',
    'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,is_day'
  )
  url.searchParams.set('timezone', 'auto')
  const response = await fetchWithTimeout(url)
  return forecastSchema.parse(await response.json()).current
}

async function fetchWithTimeout(url: URL): Promise<Response> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    })
    if (!response.ok) throw new Error(`天气服务返回 ${response.status}`)
    return response
  } finally {
    clearTimeout(timeout)
  }
}
