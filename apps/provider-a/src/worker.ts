import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import {
  buildManifest,
  signManifest,
  TESTNET_USDC_CONTRACT,
  MAINNET_USDC_CONTRACT,
  type Manifest,
} from './manifest.js'
import {
  buildPaymentChallenge,
  parsePaymentHeader,
  verifyPayment,
  type PaymentRequirements,
} from './payment.js'
import {
  getOrderBook,
  clearOrderBookCache,
  type OrderBookSnapshot,
} from './orderbook.js'
import {
  recordTransaction,
  type TransactionRecord,
} from './transactions.js'

export { clearOrderBookCache, getOrderBook }

export interface Env {
  STELLAR_NETWORK: 'testnet' | 'mainnet'
  STELLAR_PAYEE_SECRET: string
  STELLAR_PAYEE_ADDRESS: string
  PUBLIC_BASE_URL?: string
  USDC_ASSET_CONTRACT?: string
}

const DEFAULT_BASE_URL = 'https://api-a.kikis-app.xyz'

const PRICE_USDC = '0.01'

const registrationThrottle = new Map<string, number>()
const REGISTRATION_THROTTLE_MS = 60_000

export function resetRegistrationThrottle(): void {
  registrationThrottle.clear()
}

function resolveBaseUrl(env: Env): string {
  return (env.PUBLIC_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
}

function resolveUsdcContract(env: Env): string | undefined {
  if (env.USDC_ASSET_CONTRACT) return env.USDC_ASSET_CONTRACT
  return env.STELLAR_NETWORK === 'mainnet' ? MAINNET_USDC_CONTRACT : TESTNET_USDC_CONTRACT
}

function missingConfig(env: Env): string[] {
  const missing: string[] = []
  if (!env.STELLAR_PAYEE_SECRET) missing.push('STELLAR_PAYEE_SECRET')
  if (!env.STELLAR_PAYEE_ADDRESS) missing.push('STELLAR_PAYEE_ADDRESS')
  if (env.STELLAR_NETWORK === 'mainnet' && !env.USDC_ASSET_CONTRACT) {
    missing.push('USDC_ASSET_CONTRACT')
  }
  return missing
}

function isValidPayeeAddress(address: string): boolean {
  try {
    return StrKey.isValidEd25519PublicKey(address)
  } catch {
    return false
  }
}

function buildRequirements(env: Env): PaymentRequirements {
  const providerUrl = `${resolveBaseUrl(env)}/price`
  return {
    scheme: 'exact',
    network: env.STELLAR_NETWORK,
    asset: resolveUsdcContract(env) ?? TESTNET_USDC_CONTRACT,
    payTo: env.STELLAR_PAYEE_ADDRESS,
    maxAmountRequired: PRICE_USDC,
    resource: providerUrl,
    description: 'Provider A price feed',
    mimeType: 'application/json',
    maxTimeoutSeconds: 60,
    extra: {
      providerUrl,
    },
  }
}

const app = new Hono<{ Bindings: Env }>()

app.use(
  '*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Payment-Signature', 'X-Payment'],
    exposeHeaders: ['X-Payment-Requirements', 'X-Payment-Response', 'Payment-Receipt'],
    maxAge: 86400,
  }),
)

app.get('/health', (c) => {
  const missing = missingConfig(c.env)
  if (missing.length > 0) {
    return c.json({ status: 'misconfigured', missing }, 503)
  }
  if (!isValidPayeeAddress(c.env.STELLAR_PAYEE_ADDRESS)) {
    return c.json({ status: 'misconfigured', missing: ['STELLAR_PAYEE_ADDRESS'] }, 503)
  }
  return c.json({
    status: 'ok',
    network: c.env.STELLAR_NETWORK,
    payee: c.env.STELLAR_PAYEE_ADDRESS,
  })
})

app.get('/.well-known/kikis-app.json', (c) => {
  const missing = missingConfig(c.env)
  if (missing.length > 0) {
    return c.json({ status: 'misconfigured', missing }, 503)
  }

  const manifest: Manifest = buildManifest({
    network: c.env.STELLAR_NETWORK,
    payee: c.env.STELLAR_PAYEE_ADDRESS,
    baseUrl: resolveBaseUrl(c.env),
    usdcContract: resolveUsdcContract(c.env),
  })

  const signed = signManifest(manifest, c.env.STELLAR_PAYEE_SECRET)
  return c.json(signed)
})

app.options('/price', (c) => c.body(null, 204))

app.get('/price', async (c) => {
  const missing = missingConfig(c.env)
  if (missing.length > 0) {
    return c.json({ status: 'misconfigured', missing }, 503)
  }

  const requirements = buildRequirements(c.env)
  const paymentHeader = c.req.header('Payment-Signature') ?? c.req.header('X-Payment')

  if (!paymentHeader) {
    const challenge = buildPaymentChallenge(requirements)
    return new Response(JSON.stringify({ error: 'Payment Required', requirements }), {
      status: 402,
      headers: {
        'content-type': 'application/json',
        'WWW-Authenticate': challenge,
        'X-Payment-Requirements': challenge,
      },
    })
  }

  const parsed = parsePaymentHeader(paymentHeader)
  if (!parsed) {
    return c.json({ error: 'Invalid payment header' }, 400)
  }

  const verification = await verifyPayment(parsed, requirements)
  if (!verification.ok) {
    return c.json({ error: verification.reason ?? 'Payment verification failed' }, 402)
  }

  const record: TransactionRecord = {
    id: verification.txHash ?? crypto.randomUUID(),
    network: c.env.STELLAR_NETWORK,
    payee: c.env.STELLAR_PAYEE_ADDRESS,
    payer: verification.payer,
    amount: PRICE_USDC,
    asset: requirements.asset,
    providerUrl: requirements.resource,
    createdAt: new Date().toISOString(),
  }
  await recordTransaction(record)

  const snapshot: OrderBookSnapshot = await getOrderBook(c.env.STELLAR_NETWORK, 5)

  return c.json(
    {
      price: PRICE_USDC,
      network: c.env.STELLAR_NETWORK,
      orderbook: snapshot.data,
      stale: snapshot.stale,
    },
    200,
    {
      'X-Payment-Response': verification.receipt ?? 'settled',
      'Payment-Receipt': verification.receipt ?? 'settled',
    },
  )
})

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return err.getResponse()
  }
  console.error('provider-a worker error', err)
  return c.json({ error: 'Internal Server Error' }, 500)
})

export default app
