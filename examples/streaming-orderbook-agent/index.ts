import { KikisAppClient, type SessionHandle } from '@kikis-app/kikis-app'

const TARGET_UPDATES = 100
const PROVIDER_B_URL = cleanBaseUrl(process.env['PROVIDER_B_URL'] ?? 'https://api-b.kikis-app.xyz')
const ORDERBOOK_URL = `${PROVIDER_B_URL}/stream/orderbook`
const STELLAR_NETWORK = process.env['STELLAR_NETWORK'] === 'mainnet' ? 'mainnet' : 'testnet'
const AGENT_SECRET = process.env['AGENT_SECRET'] ?? ''
const COMMITMENT_SECRET = process.env['COMMITMENT_SECRET'] ?? ''

// The session handle is assigned after openSession() so the Ctrl+C handler can
// settle the highest voucher even if the user interrupts the stream.
let session: SessionHandle | undefined
// Shared pending close so concurrent shutdown signals await the same settlement
// instead of racing to exit before the first close resolves.
let closePromise: Promise<void> | undefined

function cleanBaseUrl(url: string): string {
  return url.replace(/\/$/, '')
}

function requireSecret(name: string, value: string): void {
  // Stellar secret keys start with S; fail before any network calls if setup is
  // incomplete so first-time users get a direct fix.
  if (!value.startsWith('S')) {
    throw new Error(`${name} must be a Stellar secret key beginning with S...`)
  }
}

function toNumber(value: unknown): number | null {
  // Reject null, empty and whitespace-only values before Number() so a blank
  // price is not silently coerced to 0 and accepted as a valid quote.
  if (value === null || value === undefined) return null
  if (typeof value === 'string' && value.trim() === '') return null

  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

interface OrderbookEntry {
  price?: string
  amount?: string
}

interface OrderbookPayload {
  pair?: string
  timestamp?: string
  bids?: OrderbookEntry[]
  asks?: OrderbookEntry[]
}

interface OrderbookSummary {
  pair: string
  timestamp: string
  bestBid: number
  bestAsk: number
  spread: number
  mid: number
  // True when the best ask is below the best bid, i.e. the book is crossed.
  // Crossed snapshots are reported (not skipped) so the negative spread is
  // explained rather than emitted as an unexplained market data condition.
  crossed: boolean
}

function summarizeOrderbook(update: unknown): OrderbookSummary | null {
  // Provider B returns top-of-book arrays as decimal strings. Convert only the
  // fields needed for the summary so malformed updates are easy to skip.
  const payload = update as OrderbookPayload | undefined
  const bids = Array.isArray(payload?.bids) ? payload!.bids! : []
  const asks = Array.isArray(payload?.asks) ? payload!.asks! : []
  const bestBid = toNumber(bids[0]?.price)
  const bestAsk = toNumber(asks[0]?.price)

  if (bestBid === null || bestAsk === null) {
    return null
  }

  const spread = bestAsk - bestBid
  const mid = (bestAsk + bestBid) / 2
  const crossed = bestAsk < bestBid

  // Distinguish a provider-supplied feed timestamp from a locally synthesized
  // observation time so readers can judge the feed's freshness.
  const providerTimestamp = payload?.timestamp
  const hasProviderTimestamp =
    typeof providerTimestamp === 'string' && providerTimestamp.trim() !== ''

  return {
    pair: payload?.pair ?? 'unknown',
    timestamp: hasProviderTimestamp ? providerTimestamp : new Date().toISOString(),
    timestampSource: hasProviderTimestamp ? 'provider' : 'local-observation',
    bestBid,
    bestAsk,
    spread,
    mid,
    crossed,
  }
}

function printStats(index: number, stats: OrderbookSummary): void {
  const timestampLabel =
    stats.timestampSource === 'provider' ? stats.timestamp : `${stats.timestamp} (local observation)`

  const fields = [
    `#${String(index).padStart(3, '0')}`,
    timestampLabel,
    stats.pair,
    `bestBid=${stats.bestBid.toFixed(7)}`,
    `bestAsk=${stats.bestAsk.toFixed(7)}`,
    `spread=${stats.spread.toFixed(7)}`,
    `mid=${stats.mid.toFixed(7)}`,
  ]

  if (stats.crossed) {
    fields.push('CROSSED (bestAsk < bestBid)')
  }

  console.log(fields.join(' | '))
}

function closeSession(reason: string): Promise<void> {
  // close() sends the final cumulative commitment to Provider B, which submits
  // one on-chain settlement transaction for all vouchers used by the session.
  // Reuse the in-flight close so overlapping shutdown signals await the same
  // settlement (and the same outcome) rather than exiting early.
  if (closePromise) return closePromise
  if (!session) return Promise.resolve()

  const activeSession = session
  closePromise = (async () => {
    console.log(`\n[session] closing (${reason})...`)
    const closeResult = await activeSession.close()

    console.log(`[session] settled tx hash: ${closeResult.closeTxHash}`)
    console.log(`[session] vouchers issued: ${closeResult.vouchersIssued}`)
    console.log(`[session] total paid: ${closeResult.totalPaid} USDC`)
  })()

  return closePromise
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    // A long-lived agent should always close the session before exiting; otherwise
    // the provider has no final settlement request for the consumed stream.
    // Every signal awaits the shared close promise so only the settled outcome
    // decides the exit code.
    closeSession(signal)
      .then(() => process.exit(0))
      .catch((error) => {
        console.error('[session] close failed:', error)
        process.exit(1)
      })
  })
}

async function main(): Promise<void> {
  requireSecret('AGENT_SECRET', AGENT_SECRET)
  requireSecret('COMMITMENT_SECRET', COMMITMENT_SECRET)

  // KikisApp discovers Provider B's manifest, verifies it supports
  // mpp-session, and returns a handle for voucher-backed streaming.
  const client = new KikisAppClient({
    wallet: AGENT_SECRET,
    network: STELLAR_NETWORK,
    commitmentSecret: COMMITMENT_SECRET,
  })

  console.log(`[client] network=${STELLAR_NETWORK}`)
  console.log(`[client] provider=${ORDERBOOK_URL}`)
  console.log('[session] opening MPP session...')

  session = await client.openSession(ORDERBOOK_URL)

  console.log(`[session] channel: ${session.channelId}`)
  console.log(`[session] open tx hash: ${session.openTxHash ?? 'n/a (pre-deployed channel)'}`)
  console.log(`[stream] consuming ${TARGET_UPDATES} orderbook updates\n`)

  // Track paid stream items separately from usable quotes so malformed updates
  // still count toward the stream bound without inflating the quote total.
  let paidItems = 0
  let usableQuotes = 0

  // Each iteration asks the SDK to send the next monotonic voucher, then yields
  // the provider's orderbook payload after the voucher is accepted.
  for await (const update of session.stream()) {
    const stats = summarizeOrderbook(update)
    paidItems += 1

    if (stats) {
      usableQuotes += 1
      printStats(usableQuotes, stats)
    } else {
      console.log(`#${String(paidItems).padStart(3, '0')} | skipped malformed orderbook update`)
    }

    if (paidItems >= TARGET_UPDATES) break
  }

  console.log(
    `[stream] paid items: ${paidItems} | usable quotes: ${usableQuotes}`,
  )

  await closeSession(`received ${paidItems} paid items (${usableQuotes} usable quotes)`)
}

main().catch(async (error) => {
  console.error('[fatal]', error)
  try {
    await closeSession('fatal error')
  } catch (closeError) {
    console.error('[session] close after fatal error failed:', closeError)
  }
  process.exit(1)
})
