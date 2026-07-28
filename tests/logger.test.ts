import { describe, expect, it } from 'vitest'
import { sanitizeLogValue } from '../src/main/services/logger'

describe('sanitizeLogValue', () => {
  it('隐藏 Bearer、secret 与 token', () => {
    const value = sanitizeLogValue(
      'Authorization: Bearer super-secret secret: abc123 token=xyz password: pass'
    )
    expect(value).not.toContain('super-secret')
    expect(value).not.toContain('abc123')
    expect(value).not.toContain('xyz')
    expect(value).not.toContain('password: pass')
    expect(value).toContain('[REDACTED]')
  })

  it('隐藏 URL 内嵌凭据', () => {
    expect(sanitizeLogValue('https://user:password@example.com/path')).toBe(
      'https://[REDACTED]@example.com/path'
    )
  })
})
