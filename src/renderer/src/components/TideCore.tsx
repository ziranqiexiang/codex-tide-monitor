import { useId } from 'react'
import type { AppSnapshot, QuotaWindow } from '../../../shared/types'
import {
  clampPercent,
  formatRate,
  nodeTone,
  quotaByKind,
  quotaTone,
  urgentQuota
} from '../view-model'

interface TideCoreProps {
  snapshot: AppSnapshot
  compact?: boolean
}

export type WeatherVisualKind =
  | 'none'
  | 'clear-day'
  | 'clear-night'
  | 'cloud'
  | 'fog'
  | 'rain'
  | 'snow'
  | 'storm'

export function weatherVisualKind(snapshot: AppSnapshot): WeatherVisualKind {
  const { weather } = snapshot
  if (!weather.enabled || weather.status !== 'ready' || weather.weatherCode === null) return 'none'
  const code = weather.weatherCode
  if (code === 0) return weather.isDay === false ? 'clear-night' : 'clear-day'
  if ([1, 2, 3].includes(code)) return 'cloud'
  if ([45, 48].includes(code)) return 'fog'
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'snow'
  if ([95, 96, 99].includes(code)) return 'storm'
  return 'rain'
}

function Ring({
  quota,
  radius,
  className,
  snapshot
}: {
  quota: QuotaWindow | null
  radius: number
  className: string
  snapshot: AppSnapshot
}): React.JSX.Element {
  const energyId = `ring-energy-${useId().replace(/:/gu, '')}`
  const chargeMaskId = `ring-mask-${useId().replace(/:/gu, '')}`
  const missing = quota === null || quota.stale
  const remaining = missing ? 0 : clampPercent(quota.remainingPercent)
  const tone = quotaTone(missing ? null : remaining, snapshot.settings)
  const ringColor = {
    good: 'var(--accent)',
    watch: 'var(--watch)',
    warning: 'var(--warning)',
    critical: 'var(--critical)',
    unavailable: 'var(--unavailable)'
  }[tone]
  const endAngle = ((remaining / 100) * 360 - 90) * (Math.PI / 180)
  const endX = 60 + radius * Math.cos(endAngle)
  const endY = 60 + radius * Math.sin(endAngle)

  if (missing) return <></>

  return (
    <>
      <defs>
        <linearGradient
          id={energyId}
          x1="8"
          y1="18"
          x2="112"
          y2="102"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor={ringColor} stopOpacity="0.72" />
          <stop offset="54%" stopColor={ringColor} stopOpacity="0.98" />
          <stop offset="82%" stopColor="#ffffff" stopOpacity="0.82" />
          <stop offset="100%" stopColor={ringColor} stopOpacity="1" />
        </linearGradient>
        <mask id={chargeMaskId}>
          <circle
            cx="60"
            cy="60"
            r={radius}
            pathLength="100"
            fill="none"
            stroke="#ffffff"
            strokeWidth={className === 'weekly' ? 4.2 : 5.2}
            strokeLinecap="round"
            strokeDasharray={`${remaining} ${100 - remaining}`}
          />
        </mask>
      </defs>
      <circle className="quota-ring-track" cx="60" cy="60" r={radius} pathLength="100" />
      <circle
        className={`quota-ring quota-ring--${className} tone--${tone}`}
        cx="60"
        cy="60"
        r={radius}
        pathLength="100"
        strokeDasharray={`${remaining} ${100 - remaining}`}
        style={{ stroke: `url(#${energyId})` }}
        aria-hidden="true"
      />
      <circle
        className={`quota-ring-flow quota-ring-flow--${className}`}
        cx="60"
        cy="60"
        r={radius}
        pathLength="100"
        strokeDasharray="0.55 3.45"
        mask={`url(#${chargeMaskId})`}
        style={{ '--ring-color': ringColor } as React.CSSProperties}
        aria-hidden="true"
      />
      <circle
        className={`quota-ring-comet quota-ring-comet--${className}`}
        cx="60"
        cy="60"
        r={radius}
        pathLength="100"
        strokeDasharray="5.5 94.5"
        mask={`url(#${chargeMaskId})`}
        style={{ '--ring-color': ringColor } as React.CSSProperties}
        aria-hidden="true"
      />
      {remaining > 0 && (
        <>
          <circle
            className={`quota-ring-cap-halo quota-ring-cap-halo--${className}`}
            cx={endX}
            cy={endY}
            r={className === 'weekly' ? 2.9 : 3.5}
            style={{ '--ring-color': ringColor } as React.CSSProperties}
            aria-hidden="true"
          />
          <circle
            className={`quota-ring-cap quota-ring-cap--${className}`}
            cx={endX}
            cy={endY}
            r={className === 'weekly' ? 1.15 : 1.45}
            style={{ '--ring-color': ringColor } as React.CSSProperties}
            aria-hidden="true"
          />
        </>
      )}
    </>
  )
}

export function TideCore({ snapshot, compact = false }: TideCoreProps): React.JSX.Element {
  const gradientId = `tide-water-${useId().replace(/:/gu, '')}`
  const sphereId = `tide-sphere-${useId().replace(/:/gu, '')}`
  const clipId = `tide-clip-${useId().replace(/:/gu, '')}`
  const glowId = `tide-glow-${useId().replace(/:/gu, '')}`
  const fiveHour = quotaByKind(snapshot.quota.windows, 'fiveHour')
  const weekly = quotaByKind(snapshot.quota.windows, 'weekly')
  const urgent = urgentQuota(snapshot.quota.windows, snapshot.quota.status)
  const remaining = urgent ? clampPercent(urgent.remainingPercent) : null
  const tone = quotaTone(remaining, snapshot.settings)
  const healthTone = nodeTone(snapshot.node, snapshot.settings)
  const score = snapshot.node.benchmark?.score
  const downIntensity = Math.min(1, Math.log10(snapshot.traffic.downBps + 1) / 6)
  const upIntensity = Math.min(1, Math.log10(snapshot.traffic.upBps + 1) / 6)
  const atmosphere = weatherVisualKind(snapshot)
  const waterY = 17 + (1 - (remaining ?? 5) / 100) * 86
  const quotaDescription =
    remaining === null ? '额度数据暂不可用' : `当前最紧急额度为${urgent?.label ?? ''}，剩余${Math.round(remaining)}%`
  const networkDescription =
    score === undefined || score === null
      ? '节点健康状态暂不可用'
      : `当前节点${snapshot.node.currentNode ?? '未知'}，健康分${Math.round(score)}`

  return (
    <div
      className={`tide-core tone--${tone} node-tone--${healthTone}${compact ? ' tide-core--compact' : ''}`}
      role="img"
      aria-label={`${quotaDescription}。${networkDescription}。上传${formatRate(snapshot.traffic.upBps)}，下载${formatRate(snapshot.traffic.downBps)}`}
      style={
        {
          '--readout-color':
            remaining !== null && remaining >= 52 ? '#f5ffff' : 'var(--text)',
          '--readout-shadow':
            remaining !== null && remaining >= 52
              ? 'rgba(3, 35, 47, 0.7)'
              : 'rgba(255, 255, 255, 0.82)'
        } as React.CSSProperties
      }
    >
      <svg className="tide-core__rings" viewBox="0 0 120 120" aria-hidden="true">
        <Ring quota={weekly} radius={55} className="weekly" snapshot={snapshot} />
        <Ring quota={fiveHour} radius={48} className="five-hour" snapshot={snapshot} />
      </svg>

      <div
        className={`tide-core__orbitals tide-core__orbitals--${atmosphere}`}
        style={
          {
            '--down-intensity': downIntensity,
            '--up-intensity': upIntensity
          } as React.CSSProperties
        }
        aria-hidden="true"
      >
        <span className="micro-orbit micro-orbit--one"><i /></span>
        <span className="micro-orbit micro-orbit--two"><i /></span>
        <span className="micro-orbit micro-orbit--three"><i /></span>
        {atmosphere !== 'clear-day' && (
          <span className="weather-atmosphere">
            <i />
            <i />
            <i />
            <i />
          </span>
        )}
      </div>

      <div className="tide-core__sphere" aria-hidden="true">
        <svg className="tide-core__fluid" viewBox="0 0 120 120">
          <defs>
            <radialGradient id={sphereId} cx="32%" cy="24%" r="78%">
              <stop offset="0%" stopColor="rgba(255,255,255,.92)" />
              <stop offset="38%" stopColor="var(--surface-raised)" />
              <stop offset="100%" stopColor="var(--surface-solid)" />
            </radialGradient>
            <linearGradient id={gradientId} x1="16%" y1="0%" x2="82%" y2="100%">
              <stop offset="0%" stopColor="var(--water-a)" />
              <stop offset="48%" stopColor="var(--water-b)" />
              <stop
                offset="100%"
                stopColor="color-mix(in srgb, var(--water-b) 72%, #071d32)"
              />
            </linearGradient>
            <clipPath id={clipId}>
              <circle cx="60" cy="60" r="45" />
            </clipPath>
            <filter id={glowId} x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="3.2" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <circle cx="60" cy="60" r="45" fill={`url(#${sphereId})`} />
          <g clipPath={`url(#${clipId})`}>
            <g
              className="tide-core__water-body"
              style={{ '--surface-y': `${waterY}px` } as React.CSSProperties}
            >
              <rect x="0" y="0" width="120" height="126" fill={`url(#${gradientId})`} />
              <g className="tide-core__wave tide-core__wave--back">
                <path d="M-120 1 C-105 -3 -90 -3 -75 1 S-45 5 -30 1 S0 -3 15 1 S45 5 60 1 S90 -3 105 1 S135 5 150 1 S180 -3 195 1 S225 5 240 1 L240 126 L-120 126Z" />
              </g>
              <g className="tide-core__wave tide-core__wave--front">
                <path d="M-120 0 C-106 -6 -91 -6 -76 0 S-46 6 -31 0 S-1 -6 14 0 S44 6 59 0 S89 -6 104 0 S134 6 149 0 S179 -6 194 0 S224 6 239 0 L239 126 L-120 126Z" />
              </g>
              <path
                className="tide-core__surface-glow"
                d="M-15 0 C0 -6 15 -6 30 0 S60 6 75 0 S105 -6 120 0 S150 6 165 0"
                fill="none"
              />
              <path
                className="tide-core__surface-line"
                d="M-15 0 C0 -6 15 -6 30 0 S60 6 75 0 S105 -6 120 0 S150 6 165 0"
                fill="none"
              />
              <ellipse className="tide-core__caustic tide-core__caustic--one" cx="48" cy="29" rx="27" ry="7" />
              <ellipse className="tide-core__caustic tide-core__caustic--two" cx="83" cy="53" rx="18" ry="5" />
              <circle className="tide-core__bubble tide-core__bubble--one" cx="33" cy="48" r="1.7" />
              <circle className="tide-core__bubble tide-core__bubble--two" cx="86" cy="32" r="1.2" />
              <circle className="tide-core__bubble tide-core__bubble--three" cx="70" cy="72" r="1.5" />
            </g>
          </g>

          <circle className="tide-core__inner-rim" cx="60" cy="60" r="45" />
          <path className="tide-core__specular" d="M30 48 C33 31 45 22 59 20" />
          <ellipse className="tide-core__lens" cx="46" cy="31" rx="13" ry="4.2" />
          <path
            className="tide-core__bottom-refraction"
            d="M32 86 C48 99 74 100 90 85"
            filter={`url(#${glowId})`}
          />
        </svg>

        <div
          className="tide-core__particles tide-core__particles--down"
          style={
            {
              '--particle-opacity': downIntensity,
              '--particle-duration': `${Math.max(0.85, 3.1 - downIntensity * 2).toFixed(2)}s`
            } as React.CSSProperties
          }
        >
          <i />
          <i />
          <i />
        </div>
        <div
          className="tide-core__particles tide-core__particles--up"
          style={
            {
              '--particle-opacity': upIntensity,
              '--particle-duration': `${Math.max(0.85, 3.1 - upIntensity * 2).toFixed(2)}s`
            } as React.CSSProperties
          }
        >
          <i />
          <i />
        </div>
      </div>

      <div className="tide-core__readout" aria-hidden="true">
        <span className="tide-core__value">{remaining === null ? '—' : Math.round(remaining)}</span>
        {remaining !== null && <span className="tide-core__unit">%</span>}
      </div>

      <span className="tide-core__pulse" aria-hidden="true" />
    </div>
  )
}
