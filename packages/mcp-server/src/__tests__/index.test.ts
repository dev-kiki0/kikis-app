import { describe, expect, it } from 'vitest'

import { parseToolTimeoutMs } from '../index.js'

describe('parseToolTimeoutMs', () => {
  it('uses the default when the override is unset', () => {
    expect(parseToolTimeoutMs(undefined)).toBe(30_000)
  })

  it('accepts a positive integer within Node timer bounds', () => {
    expect(parseToolTimeoutMs('1500')).toBe(1500)
    expect(parseToolTimeoutMs('2147483647')).toBe(2147483647)
  })

  it('rejects a fractional override', () => {
    expect(() => parseToolTimeoutMs('1500.5')).toThrow(/KIKIS_APP_TOOL_TIMEOUT_MS/)
  })

  it('rejects an override above the signed 32-bit timer limit', () => {
    expect(() => parseToolTimeoutMs('2147483648')).toThrow(/KIKIS_APP_TOOL_TIMEOUT_MS/)
  })

  it('rejects non-positive and non-numeric overrides', () => {
    expect(() => parseToolTimeoutMs('0')).toThrow(/KIKIS_APP_TOOL_TIMEOUT_MS/)
    expect(() => parseToolTimeoutMs('-5')).toThrow(/KIKIS_APP_TOOL_TIMEOUT_MS/)
    expect(() => parseToolTimeoutMs('abc')).toThrow(/KIKIS_APP_TOOL_TIMEOUT_MS/)
  })
})
