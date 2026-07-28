import { z } from 'zod'

export const windowModeSchema = z.enum(['orb', 'panel', 'edge'])
export const scanModeSchema = z.enum(['preview', 'switch'])

const loopbackControllerSchema = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value)
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  }, '控制接口必须是本机 HTTP 地址。')

const httpsEndpointSchema = z
  .string()
  .url()
  .refine((value) => new URL(value).protocol === 'https:', '探测地址必须使用 HTTPS。')

export const settingsPatchSchema = z.object({
  theme: z.enum(['system', 'light', 'dark']).optional(),
  windowMode: windowModeSchema.optional(),
  alwaysOnTop: z.boolean().optional(),
  autoStart: z.boolean().optional(),
  reduceMotion: z.boolean().optional(),
  orbSize: z.union([z.literal(80), z.literal(96), z.literal(112)]).optional(),
  sloshIntensityPercent: z.number().int().min(30).max(180).optional(),
  sloshSettleMs: z.number().int().min(500).max(2400).optional(),
  energySpeedPercent: z.number().int().min(50).max(180).optional(),
  glowIntensityPercent: z.number().int().min(0).max(150).optional(),
  weatherEnabled: z.boolean().optional(),
  weatherCity: z.string().trim().max(80).optional(),
  tiboFeedEnabled: z.boolean().optional(),
  quotaWarningPercent: z.number().min(11).max(49).optional(),
  quotaCriticalPercent: z.number().min(1).max(24).optional(),
  nodeWarningScore: z.number().min(61).max(95).optional(),
  nodeCriticalScore: z.number().min(20).max(79).optional(),
  controllerUrl: loopbackControllerSchema.nullable().optional(),
  selectorName: z.string().min(1).nullable().optional(),
  probeEndpoints: z
    .object({
      chatgpt: httpsEndpointSchema,
      latency: httpsEndpointSchema,
      download: httpsEndpointSchema,
      upload: httpsEndpointSchema
    })
    .optional(),
  deepScanAcknowledged: z.boolean().optional(),
  lastWindowBounds: z
    .object({
      x: z.number().int(),
      y: z.number().int(),
      displayId: z.string()
    })
    .nullable()
    .optional()
})

export const manualConnectionSchema = z.object({
  controllerUrl: loopbackControllerSchema.nullable(),
  selectorName: z.string().trim().min(1).max(160).nullable(),
  secret: z.string().max(512).nullable()
})
