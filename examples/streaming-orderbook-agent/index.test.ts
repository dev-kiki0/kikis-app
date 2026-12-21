import { describe, expect, it } from 'vitest'
import { summarizeOrderbook } from './index'

describe('summarizeOrderbook', () => {
  it('reports a normal bid-ask spread', () => {
    const summary = summarizeOrderbook({
      bids: [[100, 1]],
      asks: [[101, 1]],
    })

    expect(summary.status).toBe('normal')
    expect(summary.crossed).toBe(false)
    expect(summary.spread).toBe(1)
    expect(summary.message).toContain('Spread is 1')
  })

  it('flags crossed quotes instead of reporting an unexplained negative spread', () => {
    const summary = summarizeOrderbook({
      bids: [[101, 1]],
      asks: [[100, 1]],
    })

    expect(summary.status).toBe('crossed')
    expect(summary.crossed).toBe(true)
    expect(summary.message).toContain('Crossed quotes detected')
    expect(summary.message).toContain('skipped')
  })

  it('handles an empty orderbook', () => {
    const summary = summarizeOrderbook({ bids: [], asks: [] })

    expect(summary.status).toBe('empty')
    expect(summary.spread).toBeNull()
  })
})
