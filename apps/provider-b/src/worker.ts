import type { Env } from './env.js'
import { findConfigProblems } from './config.js'

export { ChannelSession } from './ChannelSession.js'

/**
 * Returns true when the request carries a payment credential (a voucher or
 * payment header). Unpaid requests must be challenged with 402.
 */
function hasPayment(request: Request): boolean {
  const auth = request.headers.get('authorization')
  if (auth && /^voucher\s+/i.test(auth)) return true
  return Boolean(
    request.headers.get('x-payment') ||
      request.headers.get('x-voucher') ||
      request.headers.get('payment-signature'),
  )
}

/**
 * Builds the HTTP 402 payment-required challenge for an unpaid request.
 */
function paymentRequiredResponse(request: Request, env: Env): Response {
  const url = new URL(request.url)
  const challenge = {
    error: 'Payment required',
    accepts: [
      {
        scheme: 'voucher',
        network: env.STELLAR_NETWORK === 'mainnet' ? 'mainnet' : 'testnet',
        resource: url.pathname,
        payee: env.STELLAR_PAYEE_ADDRESS ?? null,
        channel: env.CHANNEL_CONTRACT_ID ?? null,
      },
    ],
  }
  return Response.json(challenge, {
    status: 402,
    headers: { 'WWW-Authenticate': 'Voucher realm="provider-b"' },
  })
}

/**
 * Edge entry point. Everything that touches session state is forwarded to a
 * single Durable Object, named after the channel contract, so all vouchers for
 * a channel serialize through one instance with shared memory.
 *
 * `/health` is answered here because it reads no session state and should stay
 * up even if the object is busy.
 *
 * Note: the `registry` field reports configuration presence only — it is
 * `'connected'` when both `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` are set,
 * without performing a Supabase query. It does not verify registry reachability.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/health') {
      const addr = env.STELLAR_PAYEE_ADDRESS
      const missing = findConfigProblems(env)
      return Response.json(
        {
          status: missing.length > 0 ? 'misconfigured' : 'ok',
          network: env.STELLAR_NETWORK === 'mainnet' ? 'mainnet' : 'testnet',
          payee: addr ? `${addr.slice(0, 6)}...${addr.slice(-4)}` : 'not configured',
          // Configuration presence only: both env values set, no Supabase query.
          registry: env.SUPABASE_URL && env.SUPABASE_SERVICE_KEY ? 'connected' : 'not configured',
          channel: env.CHANNEL_CONTRACT_ID ? 'configured' : 'not configured',
          ...(missing.length > 0 ? { missing } : {}),
        },
        { status: missing.length > 0 ? 503 : 200 },
      )
    }

    // Payment enforcement for the orderbook stream must happen before any
    // configuration check, so an unpaid request always gets a 402 challenge
    // (never a 500) regardless of provider config state.
    if (url.pathname === '/stream/orderbook' && !hasPayment(request)) {
      return paymentRequiredResponse(request, env)
    }

    const missing = findConfigProblems(env)
    if (missing.length > 0 || !env.CHANNEL_CONTRACT_ID) {
      return Response.json(
        { error: `Provider misconfigured: ${missing.join(', ')} unset`, missing },
        { status: 500 },
      )
    }

    const id = env.CHANNEL_SESSION.idFromName(env.CHANNEL_CONTRACT_ID)
    return env.CHANNEL_SESSION.get(id).fetch(request)
  },

  /**
   * Cron trigger entry point (runs every 15 minutes).
   * Forwards reconciliation to the ChannelSession Durable Object so settlement
   * serializes against live voucher traffic instead of racing it.
   */
  async scheduled(
    _controller: unknown,
    env: Env,
    _ctx?: unknown,
  ): Promise<void> {
    if (!env.CHANNEL_CONTRACT_ID || !env.CHANNEL_SESSION) {
      console.warn('[reconcile] Skipped: CHANNEL_CONTRACT_ID or the CHANNEL_SESSION binding is not set')
      return
    }
    const id = env.CHANNEL_SESSION.idFromName(env.CHANNEL_CONTRACT_ID)
    const stub = env.CHANNEL_SESSION.get(id)

    let stats
    try {
      stats = await stub.reconcileSessions()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(
        `[reconcile] Durable Object RPC failed for channel ${env.CHANNEL_CONTRACT_ID}: ${message}`,
        error,
      )
      throw error
    }

    if (!stats) {
      console.warn('[reconcile] Skipped: SUPABASE_URL, SUPABASE_SERVICE_KEY or STELLAR_PAYEE_SECRET is not set')
      return
    }

    console.log(
      `[reconcile] orphaned=${stats.orphanedCount} recovered=${stats.recoveredCount} ` +
        `skipped=${stats.skippedCount} failed=${stats.failedCount}`,
    )
    for (const { channelId, reason } of stats.errors) {
      console.error(`[reconcile] close failed for ${channelId}: ${reason}`)
    }
  },
}
