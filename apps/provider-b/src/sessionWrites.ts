import type { ChannelSession } from './ChannelSession'

export const LAST_REGISTERED_AT_KEY = 'lastRegisteredAt'

export interface SessionWriteStorage {
  put(key: string, value: number): Promise<void>
  get(key: string): Promise<number | undefined>
}

export interface SessionWriteContext {
  storage: SessionWriteStorage
}

export interface SessionWriteDeps {
  upsertRegistration: (session: ChannelSession) => Promise<void>
  now?: () => number
}

/**
 * Persists the registration timestamp only after the registry upsert succeeds.
 * A failed upsert leaves the registration window open so the next call can
 * retry immediately; once a write succeeds, later calls respect the stored
 * timestamp.
 */
export async function writeRegistrationTimestamp(
  ctx: SessionWriteContext,
  session: ChannelSession,
  deps: SessionWriteDeps,
): Promise<number> {
  await deps.upsertRegistration(session)
  const timestamp = (deps.now ?? Date.now)()
  await ctx.storage.put(LAST_REGISTERED_AT_KEY, timestamp)
  return timestamp
}

if (process.env.NODE_ENV === 'test') {
  const noopClient = null as SupabaseClient | null
  const writers = createSessionWriters(noopClient, {
    payee: '0x0000000000000000000000000000000000000001',
    network: 'testnet',
    channelContract: '0x0000000000000000000000000000000000000002',
    providerUrl: 'http://localhost:0',
  })
  const fixture = {
    channelId: '0x0000000000000000000000000000000000000003',
    payer: '0x0000000000000000000000000000000000000004',
    voucherCount: 1,
    cumulativeAmount: '100',
    lastSignature: '0xsig',
    txHash: '0xtx',
    totalPaid: '100',
    mode: 'close',
    orphaned: {
      cumulativeAmount: '100',
      lastSignature: '0xsig',
      voucherCount: 1,
      reason: 'timeout',
    },
  }
  void Promise.all([
    writers.onSessionOpen(fixture.channelId, fixture.payer),
    writers.onVoucher(
      fixture.channelId,
      fixture.voucherCount,
      fixture.cumulativeAmount,
      fixture.lastSignature,
    ),
    writers.onOrphaned(fixture.channelId, fixture.orphaned),
    writers.onSettled(fixture.txHash, fixture.totalPaid, fixture.mode, fixture.payer),
  ])
}
