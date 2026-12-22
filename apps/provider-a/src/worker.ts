import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { createPaymentMiddleware } from '@kikis/sdk'
import { buildManifest, signManifest, TESTNET_USDC_CONTRACT } from './manifest.js'
import { registerProvider } from './registry.js'

export interface Env {
  STELLAR_NETWORK: 'testnet' | 'mainnet'
  STELLAR_PAYEE_SECRET?: string
  STELLAR_PAYEE_ADDRESS?: string
  PUBLIC_BASE_URL?: string
  USDC_ASSET_CONTRACT?: string
  SUPABASE_URL?: string
  SUPABASE_SERVICE_ROLE_KEY?: string
  SUPABASE?: unknown
}

const app = new Hono<{ Bindings: Env }>()

app.use('*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Payment-Signature', 'X-Payment', 'Authorization'],
  exposeHeaders: ['X-Payment-Requirements', 'X-Payment-Response', 'Payment-Receipt'],
}))

app.get('/health', (c) => {
  const env = c.env
  const missing: string[] = []
  if (!env.STELLAR_PAYEE_SECRET) missing.push('STELLAR_PAYEE_SECRET')
  if (env.STELLAR_NETWORK === 'mainnet' && !env.USDC_ASSET_CONTRACT) {
    missing.push('USDC_ASSET_CONTRACT')
  }
  if (missing.length > 0) {
    return c.json({ status: 'misconfigured', missing }, 503)
  }
  return c.json({
    status: 'ok',
    network: env.STELLAR_NETWORK,
    payee: env.STELLAR_PAYEE_ADDRESS,
  })
})

app.get('/.well-known/kikis-app.json', async (c) => {
  const env = c.env
  const manifest = buildManifest({
    network: env.STELLAR_NETWORK,
    payee: env.STELLAR_PAYEE_ADDRESS ?? '',
    baseUrl: env.PUBLIC_BASE_URL ?? new URL(c.req.url).origin,
    usdcAssetContract: env.USDC_ASSET_CONTRACT ?? TESTNET_USDC_CONTRACT,
  })
  const signed = await signManifest(manifest, env.STELLAR_PAYEE_SECRET ?? '')
  return c.json(signed)
})

app.use('/price', async (c, next) => {
  const env = c.env
  const middleware = createPaymentMiddleware({
    network: env.STELLAR_NETWORK,
    payee: env.STELLAR_PAYEE_ADDRESS ?? '',
    secret: env.STELLAR_PAYEE_SECRET ?? '',
    usdcAssetContract: env.USDC_ASSET_CONTRACT ?? TESTNET_USDC_CONTRACT,
  })
  return middleware(c, next)
})

app.get('/price', (c) => c.json({ price: '0.01', asset: 'USDC' }))

// --- Orderbook cache (2s TTL, 30s stale window, in-flight coalescing) ---

interface OrderBookSnapshot {
  asks: Array<{ price: string; amount: string }>
  bids: Array<{ price: string; amount: string }>
}

interface OrderBookCacheEntry {
  data: OrderBookSnapshot
  fetchedAt: number
}

const ORDERBOOK_TTL_MS = 2_000
const ORDERBOOK_STALE_MS = 30_000
const DEFAULT_ORDERBOOK_LIMIT = 20

const orderBookCache = new Map<string, OrderBookCacheEntry>()
const orderBookInFlight = new Map<string, Promise<OrderBookSnapshot>>()

export function clearOrderBookCache(): void {
  orderBookCache.clear()
  orderBookInFlight.clear()
}

function orderBookCacheKey(network: 'testnet' | 'mainnet', pairId: number, limit: number): string {
  return `${network}:${pairId}:${limit}`
}

function isOrderBookEntry(value: unknown): value is { price: string; amount: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const entry = value as Record<string, unknown>
  return typeof entry.price === 'string' && typeof entry.amount === 'string'
}

function isValidOrderBookSnapshot(value: unknown): value is OrderBookSnapshot {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const obj = value as Record<string, unknown>
  return (
    Array.isArray(obj.asks) &&
    obj.asks.every(isOrderBookEntry) &&
    Array.isArray(obj.bids) &&
    obj.bids.every(isOrderBookEntry)
  )
}

function horizonOrderBookUrl(network: 'testnet' | 'mainnet', pairId: number, limit: number): string {
  const base = network === 'mainnet'
    ? 'https://horizon.stellar.org'
    : 'https://horizon-testnet.stellar.org'
  return `${base}/order_book?selling_asset_type=native&buying_asset_type=credit_alphanum4&buying_asset_code=USDC&buying_asset_issuer=${TESTNET_USDC_CONTRACT}&limit=${limit}&pair_id=${pairId}`
}

export async function getOrderBook(
  network: 'testnet' | 'mainnet',
  pairId: number,
  limit: number = DEFAULT_ORDERBOOK_LIMIT,
): Promise<{ data: OrderBookSnapshot; stale: boolean }> {
  const key = orderBookCacheKey(network, pairId, limit)
  const now = Date.now()
  const cached = orderBookCache.get(key)

  if (cached && now - cached.fetchedAt < ORDERBOOK_TTL_MS) {
    return { data: cached.data, stale: false }
  }

  let inFlight = orderBookInFlight.get(key)
  if (!inFlight) {
    inFlight = (async () => {
      const res = await fetch(horizonOrderBookUrl(network, pairId, limit))
      if (!res.ok) {
        throw new Error(`Horizon responded ${res.status}`)
      }
      const raw: unknown = await res.json()
      if (!isValidOrderBookSnapshot(raw)) {
        throw new Error('Malformed Horizon orderbook payload')
      }
      orderBookCache.set(key, { data: raw, fetchedAt: Date.now() })
      return raw
    })()
    orderBookInFlight.set(key, inFlight)
    inFlight.finally(() => orderBookInFlight.delete(key)).catch(() => {})
  }

  try {
    const data = await inFlight
    return { data, stale: false }
  } catch (err) {
    if (cached && now - cached.fetchedAt < ORDERBOOK_STALE_MS) {
      return { data: cached.data, stale: true }
    }
    throw err
  }
}

// --- Manifest registration throttle ---

const REGISTRATION_WINDOW_MS = 60_000
let lastRegistrationAt = 0
let registrationInFlight: Promise<void> | null = null

export function resetRegistrationThrottle(): void {
  lastRegistrationAt = 0
  registrationInFlight = null
}

function scheduleRegistration(env: Env, signed: unknown, baseUrl: string): void {
  const now = Date.now()
  if (registrationInFlight) return
  if (now - lastRegistrationAt < REGISTRATION_WINDOW_MS) return

  lastRegistrationAt = now
  registrationInFlight = registerProvider({
    supabase: env.SUPABASE,
    manifest: signed,
    baseUrl,
    verified: true,
  })
    .catch((err) => {
      console.error('Failed to register provider manifest:', err)
    })
    .finally(() => {
      registrationInFlight = null
    })
}

app.post('/apps', async (c) => {
  const env = c.env
  const body = (await c.req.json().catch(() => ({}))) as { name?: string }
  const baseUrl = env.PUBLIC_BASE_URL ?? new URL(c.req.url).origin
  const manifest = buildManifest({
    network: env.STELLAR_NETWORK,
    payee: env.STELLAR_PAYEE_ADDRESS ?? '',
    baseUrl,
    usdcAssetContract: env.USDC_ASSET_CONTRACT ?? TESTNET_USDC_CONTRACT,
  })
  const signed = await signManifest(manifest, env.STELLAR_PAYEE_SECRET ?? '')

  if (env.SUPABASE) {
    scheduleRegistration(env, signed, baseUrl)
  }

  return c.json({ ok: true, name: body.name ?? null, manifest: signed }, 201)
})

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return app.fetch(request, env, ctx)
  },
}
