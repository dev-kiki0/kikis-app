import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
GlobalRegistrator.register()
import * as RTL from '@testing-library/react'
const { renderHook, waitFor, act } = RTL
import { Keypair } from '@stellar/stellar-sdk'
import { createElement, type ReactNode } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { KikisAppClient } from '../../client/KikisAppClient.js'
import { KikisAppProvider } from '../context.js'
import { useTxLog } from '../useTxLog.js'

function fakeSupabase(rows: unknown[]): SupabaseClient {
  const channel = {
    on() { return this },
    subscribe() { return this },
  }
  return {
    from() {
      return {
        select() { return this },
        order() { return this },
        limit() { return this },
        eq() { return this },
        then(resolve: (v: { data: unknown[] }) => void) {
          resolve({ data: rows })
        },
      } as unknown as ReturnType<SupabaseClient['from']>
    },
    channel() {
      return channel as unknown as ReturnType<SupabaseClient['channel']>
    },
    removeChannel() {
      return Promise.resolve('ok')
    },
  } as unknown as SupabaseClient
}

describe('useTxLog', () => {
  it('returns initial rows from Supabase', async () => {
    const client = new KikisAppClient({
      wallet: Keypair.random().secret(),
      network: 'testnet',
    })
    const rows = [
      { id: '1', tx_hash: 'h1', mode: 'x402', amount: '0.001', channel_id: null, created_at: 'now' },
    ]
    const supabase = fakeSupabase(rows)
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(KikisAppProvider, { client, supabase, children })

    const { result } = renderHook(() => useTxLog({ limit: 10 }), { wrapper })

    await waitFor(() => assert.equal(result.current.length, 1))
    assert.equal(result.current[0]?.tx_hash, 'h1')
  })

  it('keeps second subscription active when first consumer with same sessionId unmounts', async () => {
    const client = new KikisAppClient({
      wallet: Keypair.random().secret(),
      network: 'testnet',
    })

    type InsertHandler = (payload: { new: Record<string, unknown> }) => void
    const activeChannels = new Map<string, { handler?: InsertHandler }>()
    const removedTopics: string[] = []

    const supabase = {
      from() {
        let modeFilter: string | undefined
        const builder = {
          select() { return builder },
          order() { return builder },
          limit() { return builder },
          eq(col: string, val: string) {
            if (col === 'mode') modeFilter = val
            return builder
          },
          then(resolve: (v: { data: unknown[]; error: null }) => void) {
            const initial = [
              { id: '1', tx_hash: 'h-x402', mode: 'x402', amount: '0.01', session_id: 'chan-1', created_at: '2026-01-01T00:00:00Z' },
              { id: '2', tx_hash: 'h-mpp', mode: 'mpp-charge', amount: '0.02', session_id: 'chan-1', created_at: '2026-01-01T00:00:01Z' },
            ].filter((r) => !modeFilter || r.mode === modeFilter)
            resolve({ data: initial, error: null })
          },
        }
        return builder
      },
      channel(topic: string) {
        const entry: { topic: string; handler?: InsertHandler } = { topic }
        activeChannels.set(topic, entry)
        const ch = {
          topic,
          on(_event: string, _filter: unknown, cb: InsertHandler) {
            entry.handler = cb
            return ch
          },
          subscribe() {
            return ch
          },
        }
        return ch
      },
      removeChannel(ch: { topic: string }) {
        removedTopics.push(ch.topic)
        activeChannels.delete(ch.topic)
        return Promise.resolve('ok')
      },
    } as unknown as SupabaseClient

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(KikisAppProvider, { client, supabase, children })

    const first = renderHook(
      () => useTxLog({ sessionId: 'chan-1', mode: 'x402' }),
      { wrapper },
    )
    const second = renderHook(
      () => useTxLog({ sessionId: 'chan-1', mode: 'mpp-charge' }),
      { wrapper },
    )

    await waitFor(() => {
      assert.equal(first.result.current.length, 1)
      assert.equal(second.result.current.length, 1)
    })
    assert.equal(activeChannels.size, 2)

    // Unmount the first consumer; only its channel should be removed.
    first.unmount()
    assert.equal(removedTopics.length, 1)
    assert.equal(activeChannels.size, 1)

    // Deliver a new Realtime INSERT to the remaining active channel.
    const remainingChannel = Array.from(activeChannels.values())[0]
    assert.ok(remainingChannel?.handler)
    act(() => {
      remainingChannel.handler!({
        new: {
          id: '3',
          tx_hash: 'h-mpp-2',
          mode: 'mpp-charge',
          amount: '0.03',
          session_id: 'chan-1',
          created_at: '2026-01-01T00:00:02Z',
        },
      })
    })

    await waitFor(() => assert.equal(second.result.current.length, 2))
    assert.equal(second.result.current[0]?.tx_hash, 'h-mpp-2')
    second.unmount()
  })
})
