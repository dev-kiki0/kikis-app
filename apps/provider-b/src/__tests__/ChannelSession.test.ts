import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ChannelSession, startOrderbookPush } from '../ChannelSession.js'
import type { ReconciliationStats } from '@kikis-app/kikis-app/provider/hono'

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('startOrderbookPush — timer teardown on broken sockets', () => {
  it('pushes snapshots while the socket is open and stops on demand', async () => {
    const sent: string[] = []
    const socket = {
      readyState: 1,
      send: (data: string) => {
        sent.push(data)
      },
    }
    let fetches = 0
    const pusher = startOrderbookPush(
      socket,
      async () => ({ seq: ++fetches }),
      10,
    )

    await delay(45)
    pusher.stop()
    assert.ok(fetches >= 2, 'expected periodic pushes while the socket is open')
    assert.equal(sent.length, fetches)
    assert.equal(JSON.parse(sent[0]!).seq, 1, 'first push must fire immediately')

    const fetchesAfterStop = fetches
    await delay(40)
    assert.equal(fetches, fetchesAfterStop, 'stop() must tear the interval down')
  })

  it('stops polling when the socket is no longer open (abnormal disconnect, no onClose)', async () => {
    const socket = { readyState: 1, send: () => {} }
    let fetches = 0
    const pusher = startOrderbookPush(socket, async () => ({ seq: ++fetches }), 10)

    await delay(30)
    // Client vanished without a close frame — onClose will never fire.
    socket.readyState = 3

    // Let any in-flight push finish and the next tick detect the dead socket.
    await delay(30)
    const fetchesAfterDisconnect = fetches
    await delay(50)
    assert.equal(
      fetches,
      fetchesAfterDisconnect,
      'no phantom Horizon polling may continue after the socket dies',
    )
    pusher.stop()
  })

  it('stops polling when send() throws (broken pipe)', async () => {
    const socket = {
      readyState: 1,
      send: () => {
        throw new Error('broken pipe')
      },
    }
    let fetches = 0
    startOrderbookPush(socket, async () => ({ seq: ++fetches }), 10)

    await delay(50)
    assert.equal(fetches, 1, 'the interval must be torn down after the first failed send')
  })

  it('keeps polling after a transient fetch failure', async () => {
    const socket = { readyState: 1, send: () => {} }
    let fetches = 0
    const pusher = startOrderbookPush(
      socket,
      async () => {
        fetches++
        if (fetches === 1) throw new Error('Horizon responded 429')
        return { seq: fetches }
      },
      10,
    )

    await delay(45)
    pusher.stop()
    assert.ok(fetches >= 2, 'a Horizon blip must not permanently stop the stream')
  })

  it('never arms the interval when the socket is already closed', async () => {
    const socket = { readyState: 3, send: () => {} }
    let fetches = 0
    startOrderbookPush(socket, async () => ({ seq: ++fetches }), 10)

    await delay(30)
    assert.equal(fetches, 0)
  })

  it('does not start overlapping fetches while a snapshot is pending', async () => {
    const sent: string[] = []
    const socket = {
      readyState: 1,
      send: (data: string) => {
        sent.push(data)
      },
    }

    let fetches = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const pusher = startOrderbookPush(
      socket,
      async () => {
        fetches++
        await gate
        return { seq: fetches }
      },
      10,
    )

    // Advance several interval ticks while the first fetch is still pending.
    await delay(45)
    assert.equal(fetches, 1, 'only one fetch may be in flight at a time')
    assert.equal(sent.length, 0, 'nothing is sent until the pending fetch resolves')

    release()
    await delay(5)
    assert.equal(sent.length, 1, 'the resolved snapshot is sent exactly once')
    assert.equal(JSON.parse(sent[0]!).seq, 1)

    // After completion the next scheduled poll may run again.
    await delay(30)
    pusher.stop()
    assert.ok(fetches >= 2, 'polling resumes after the pending fetch completes')
  })

  it('blocks post-stop sends and further polling', async () => {
    const sent: string[] = []
    const socket = {
      readyState: 1,
      send: (data: string) => {
        sent.push(data)
      },
    }

    let fetches = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const pusher = startOrderbookPush(
      socket,
      async () => {
        fetches++
        await gate
        return { seq: fetches }
      },
      10,
    )

    await delay(5)
    pusher.stop()
    release()
    await delay(30)

    assert.equal(fetches, 1, 'no further fetches after stop()')
    assert.equal(sent.length, 0, 'a snapshot resolving after stop() must not be sent')
  })
})

describe('ChannelSession — reconciliation mutex', () => {
  /**
   * Structural view of the Durable Object under test: reconcileSessions is
   * the real prototype method; runReconciliation is the overridable seam the
   * tests use to control how long a reconciliation cycle takes.
   */
  type Reconciler = {
    reconcileSessions: () => Promise<ReconciliationStats | null>
    runReconciliation: () => Promise<ReconciliationStats | null>
  }

  const completed: ReconciliationStats = {
    orphanedCount: 2,
    recoveredCount: 1,
    skippedCount: 0,
    failedCount: 0,
    alreadyClosedCount: 1,
    errors: [],
  }

  it('skips a run while the previous reconciliation is still in progress', async () => {
    const session = Object.create(ChannelSession.prototype) as unknown as Reconciler

    let releaseFirst: () => void = () => {}
    const firstRunGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let runs = 0
    session.runReconciliation = async () => {
      runs++
      if (runs === 1) await firstRunGate
      return completed
    }

    // First cron trigger starts and is still running.
    const first = session.reconcileSessions()
    // Second (overlapping) trigger must be skipped, not queued behind the first.
    const second = await session.reconcileSessions()
    assert.equal(runs, 1, 'an overlapping trigger must not start a second reconciliation')
    assert.ok(second)
    assert.equal(second.recoveredCount, 0, 'the skipped run reports no work done')

    releaseFirst()
    const firstStats = await first
    assert.ok(firstStats)
    assert.equal(firstStats.recoveredCount, 1, 'the in-flight run completes normally')

    // Lock released — the next cron tick runs again.
    const third = await session.reconcileSessions()
    assert.equal(runs, 2)
    assert.ok(third)
    assert.equal(third.recoveredCount, 1)
  })

  it('releases the lock when a reconciliation fails', async () => {
    const session = Object.create(ChannelSession.prototype) as unknown as Reconciler

    let runs = 0
    session.runReconciliation = async () => {
      runs++
      if (runs === 1) throw new Error('rpc outage')
      return completed
    }

    await assert.rejects(() => session.reconcileSessions(), /rpc outage/)

    const stats = await session.reconcileSessions()
    assert.equal(runs, 2, 'a failed run must not leave the mutex stuck')
    assert.equal(stats?.recoveredCount, 1)
  })
})

describe('ChannelSession — provider registration throttling', () => {
  type Registrar = {
    ctx: {
      storage: {
        get: (key: string) => Promise<number | undefined>
        put: (key: string, value: number) => Promise<void>
      }
      waitUntil: (promise: Promise<unknown>) => void
    }
    env: Record<string, unknown>
    ensureProviderRegistered: () => Promise<void>
  }

  const makeSession = (initial: number | undefined) => {
    const store = new Map<string, number>()
    if (initial !== undefined) store.set('last_registered_at', initial)
    const session = Object.create(ChannelSession.prototype) as unknown as Registrar
    session.ctx = {
      storage: {
        get: async (key: string) => store.get(key),
        put: async (key: string, value: number) => {
          store.set(key, value)
        },
      },
      waitUntil: () => {},
    }
    session.env = {}
    return { session, store }
  }

  it('leaves the registration window open after a failed registry write', async () => {
    const { session, store } = makeSession(undefined)
    const writes: number[] = []
    let upserts = 0

    // Reject the first mock upsert, then succeed on subsequent attempts.
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      upserts++
      if (upserts === 1) {
        return new Response('registry unavailable', { status: 503 })
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    try {
      // First call fails — the timestamp must NOT be persisted.
      await assert.rejects(() => session.ensureProviderRegistered())
      assert.equal(upserts, 1)
      assert.equal(
        store.get('last_registered_at'),
        undefined,
        'a failed registration must not persist the throttle timestamp',
      )

      // Second call retries immediately and succeeds, persisting the timestamp.
      await session.ensureProviderRegistered()
      assert.equal(upserts, 2, 'the next call after a failure must retry immediately')
      const persisted = store.get('last_registered_at')
      assert.ok(persisted !== undefined, 'a successful registration must persist the timestamp')
      writes.push(persisted)

      // Third call within the throttle window must be skipped.
      await session.ensureProviderRegistered()
      assert.equal(upserts, 2, 'later calls must respect the successful timestamp')
      assert.equal(store.get('last_registered_at'), persisted)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
