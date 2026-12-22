import type { KikisAppManifest } from '@kikis-app/kikis-app'
import {
  TESTNET_USDC_CONTRACT,
  USDC_ISSUERS,
  HORIZON_URLS,
  type Network,
} from '@kikis-app/stellar-network-constants'

export { TESTNET_USDC_CONTRACT, USDC_ISSUERS, HORIZON_URLS }
export type { Network }

export const X402_PRICE = '0.001'
export const MPP_CHARGE_PRICE = '0.0008'

export interface ManifestInput {
  network: Network
  payee: string
  assetContract: string
}

export function buildManifest({ network, payee, assetContract }: ManifestInput): KikisAppManifest {
  return {
    'kikis-app': '1.0',
    name: 'Stellar DEX Price Feed',
    description: 'Real-time USDC/XLM mid-price from Stellar DEX orderbook via Horizon',
    modes: ['x402', 'mpp-charge'],
    network,
    asset: 'USDC',
    asset_contract: assetContract,
    payee,
    pricing: {
      x402: {
        amount: X402_PRICE,
        per: 'request',
        facilitator: `https://channels.openzeppelin.com/x402${network === 'mainnet' ? '' : '/testnet'}`,
      },
      'mpp-charge': { amount: MPP_CHARGE_PRICE, per: 'request' },
    },
    endpoints: { price: { method: 'GET', path: '/price' } },
    tags: ['price', 'stellar', 'dex', 'orderbook', 'usdc'],
    regions: ['IAD', 'AMS'],
    latency_hints: { IAD: 14, AMS: 22 },
    categories: ['data/price/crypto'],
  }
}

export const REGISTRATION_WINDOW_MS = 60_000

export interface RegistrationThrottle {
  shouldRegister: (key: string, now?: number) => boolean
  reset: () => void
}

/**
 * Coalesces repeated manifest registrations for the same key within a window
 * so multiple app creations share a single registry write.
 */
export function createRegistrationThrottle(
  windowMs: number = REGISTRATION_WINDOW_MS,
): RegistrationThrottle {
  const lastRegistered = new Map<string, number>()
  return {
    shouldRegister(key: string, now: number = Date.now()): boolean {
      const last = lastRegistered.get(key)
      if (last !== undefined && now - last < windowMs) {
        return false
      }
      lastRegistered.set(key, now)
      return true
    },
    reset(): void {
      lastRegistered.clear()
    },
  }
}

/**
 * Local fixture used by the e2e preflight smoke check: a manifest that carries
 * a nonempty signature but is incompatible with the SDK manifest parser.
 */
export const INVALID_SIGNED_MANIFEST_FIXTURE = {
  'kikis-app': '1.0',
  name: 'Invalid Signed Manifest Fixture',
  description: 'Nonempty signature but missing required SDK manifest fields',
  modes: ['x402'],
  network: 'testnet',
  asset: 'USDC',
  asset_contract: TESTNET_USDC_CONTRACT,
  payee: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  pricing: {},
  endpoints: {},
  signature: 'nonempty-signature',
} as const
