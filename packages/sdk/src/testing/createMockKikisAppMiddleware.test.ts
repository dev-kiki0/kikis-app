import { describe, expect, it } from 'vitest'
import {
  createMockKikisAppMiddleware,
  formatUnitsExact,
} from './createMockKikisAppMiddleware'

describe('createMockKikisAppMiddleware', () => {
  it('formats small amounts exactly', () => {
    expect(formatUnitsExact(1n)).toBe('0.0000001')
    expect(formatUnitsExact(10_000_000n)).toBe('1.0000000')
    expect(formatUnitsExact(12_345_678n)).toBe('1.2345678')
  })

  it('keeps synthetic amounts exact beyond the safe integer range', async () => {
    // Aggregate well beyond Number.MAX_SAFE_INTEGER (9_007_199_254_740_991).
    const largeUnits = 9_007_199_254_740_993n * 10_000_000n + 123_456_7n
    const middleware = createMockKikisAppMiddleware({
      voucherUnits: { 'voucher-large': largeUnits },
    })

    const amount = await middleware.getVoucherAmount('voucher-large')

    // Exact expected value derived purely from bigint arithmetic.
    const expectedWhole = largeUnits / 10_000_000n
    const expectedFraction = (largeUnits % 10_000_000n)
      .toString()
      .padStart(7, '0')
    expect(amount).toBe(`${expectedWhole.toString()}.${expectedFraction}`)
    expect(amount).toBe('90071992547409930000.1234567')
  })

  it('reports synthetic amounts via callback without precision loss', async () => {
    const largeUnits = 123_456_789_012_345_678_901_234_567n
    const seen: Array<[string, string]> = []
    const middleware = createMockKikisAppMiddleware({
      voucherUnits: { 'voucher-cb': largeUnits },
      onSyntheticAmount: (id, amount) => seen.push([id, amount]),
    })

    const amount = await middleware.getVoucherAmount('voucher-cb')

    expect(amount).toBe('12345678901234567890.1234567')
    expect(seen).toEqual([['voucher-cb', '12345678901234567890.1234567']])
  })

  it('rejects mock voucher rates beyond Stellar decimal precision', async () => {
    const middleware = createMockKikisAppMiddleware({
      voucherRates: { 'voucher-over': '1.12345678' },
    })

    await expect(middleware.getVoucherRate('voucher-over')).rejects.toThrow(
      /exceeds Stellar decimal precision/,
    )
  })
})
