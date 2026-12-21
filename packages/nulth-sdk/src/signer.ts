import type { SignAuthEntry } from '@stellar/stellar-sdk/contract'
import {
  assertAuthEntryMatchesContext,
  authDigestFromEntry,
  commitAllowlist,
  commitDailyCap,
  dayBucket,
  encodeAuthSignature,
  hashPayee,
  DEFAULT_PROVER,
  type ProverBackend,
  usdcToStroops,
} from './proof.js'
import { NulthClient } from './NulthClient.js'
import type { NulthClientConfig, PaymentAuthContext } from './types.js'

/** Compatible with @x402/stellar ClientStellarSigner */
export interface NulthStellarSigner {
  address: string
  signAuthEntry: SignAuthEntry
}

export interface NulthSignerConfig extends NulthClientConfig {
  /**
   * Pending payment context set before x402 signs auth entries.
   * @deprecated Shared mutable state causes race conditions under concurrent
   * payments. Use `createScopedPaymentSigner(config, paymentContext)` instead,
   * which binds the context immutably per payment.
   */
  paymentContext?: Omit<PaymentAuthContext, 'authEntry'>
}

/**
 * Typed configuration error thrown when a Nulth manifest or signer config is
 * missing required pricing/context data.
 */
export class NulthConfigurationError extends Error {
  readonly code: string
  readonly mode?: string

  constructor(message: string, options: { code?: string; mode?: string } = {}) {
    super(message)
    this.name = 'NulthConfigurationError'
    this.code = options.code ?? 'NULTH_CONFIGURATION_ERROR'
    this.mode = options.mode
  }
}

/**
 * Create an x402-compatible signer that pays from a Nulth ZK account.
 * Proofs are built off-chain; allowlist and cap never leave the agent.
 *
 * @deprecated Prefer `createScopedPaymentSigner` for concurrent payments — this
 * signer reads `config.paymentContext`, which is shared mutable state.
 */
export function createNulthSigner(config: NulthSignerConfig): NulthStellarSigner {
  const client = new NulthClient(config)
  const nulthAccount = config.nulthAccount

  return {
    address: nulthAccount,
    signAuthEntry: async (authEntry) => {
      const ctx = config.paymentContext
      if (!ctx) {
        throw new Error(
          'Nulth paymentContext must be set before signing — call setNulthPaymentContext()',
        )
      }

      assertAuthEntryMatchesContext(authEntry, nulthAccount, ctx)

      const proof = client.buildPaymentAuthProof({
        authEntry,
        ...ctx,
      })

      return {
        signedAuthEntry: encodeAuthSignature(proof),
        signerAddress: nulthAccount,
      }
    },
  }
}

/**
 * Create a single-use signer whose payment context is bound immutably in closure
 * scope. Each payment should get its own scoped signer so concurrent payments
 * never cross-contaminate contexts.
 */
export function createScopedPaymentSigner(
  config: NulthClientConfig,
  paymentContext: Omit<PaymentAuthContext, 'authEntry'>,
): NulthStellarSigner {
  const client = new NulthClient(config)
  const nulthAccount = config.nulthAccount
  // Freeze a private copy so later mutation of the caller's object cannot leak in.
  const ctx: Omit<PaymentAuthContext, 'authEntry'> = Object.freeze({ ...paymentContext })

  return {
    address: nulthAccount,
    signAuthEntry: async (authEntry) => {
      assertAuthEntryMatchesContext(authEntry, nulthAccount, ctx)

      const proof = client.buildPaymentAuthProof({
        authEntry,
        ...ctx,
      })

      return {
        signedAuthEntry: encodeAuthSignature(proof),
        signerAddress: nulthAccount,
      }
    },
  }
}

/**
 * Bind the next payment's public context before x402 calls signAuthEntry.
 * @deprecated Mutates shared config and is unsafe under concurrency. Use
 * `createScopedPaymentSigner` instead.
 */
export function setNulthPaymentContext(
  config: NulthSignerConfig,
  context: Omit<PaymentAuthContext, 'authEntry'>,
): void {
  config.paymentContext = context
}

/**
 * Helper to prepare payment context from manifest pricing.
 *
 * Pricing assumptions:
 * - `pricing[mode].amount` is a decimal USDC amount string (e.g. `"0.25"`),
 *   not stroops. It is parsed with `usdcToStroops`, which scales by 7 decimals
 *   (1 USDC = 10_000_000 stroops).
 * - Manifest subset consumed: root `asset_contract` (used as `assetContract`),
 *   the single `pricing[mode]` entry for the requested `mode`, and the payee.
 * - Payee override: if `pricing[mode].payee` is set it takes precedence over the
 *   root `manifest.payee`; otherwise the root payee is used.
 *
 * Example manifest with a payee override:
 * ```json
 * {
 *   "payee": "G_ROOT_PAYEE",
 *   "asset_contract": "C_USDC_CONTRACT",
 *   "pricing": {
 *     "x402": { "amount": "0.25", "payee": "G_OVERRIDE_PAYEE" }
 *   }
 * }
 * ```
 * `paymentContextFromManifest(manifest, 'x402', 123)` yields
 * `{ payee: 'G_OVERRIDE_PAYEE', amountStroops: 2_500_000n,
 *    assetContract: 'C_USDC_CONTRACT', ledgerSequence: 123 }`.
 */
export function paymentContextFromManifest(
  manifest: {
    payee: string
    asset_contract: string
    pricing: { x402?: { amount: string; payee?: string }; 'mpp-charge'?: { amount: string; payee?: string } }
  },
  mode: 'x402' | 'mpp-charge',
  ledgerSequence: number,
): Omit<PaymentAuthContext, 'authEntry'> {
  const pricing = manifest.pricing[mode]
  if (!pricing) {
    throw new NulthConfigurationError(`manifest.pricing.${mode} missing`, {
      code: 'MISSING_PRICING_MODE',
      mode,
    })
  }
  return {
    payee: pricing.payee ?? manifest.payee,
    amountStroops: usdcToStroops(pricing.amount),
    assetContract: manifest.asset_contract,
    ledgerSequence,
  }
}

/** Initialize off-chain policy from explicit allowlist + cap (hashed before use) */
export function createPolicyState(input: {
  dailyCapUsdc: string
  allowedPayees: readonly string[]
  witnessSecret: string
  expiryLedger?: number
  ledgerSequence?: number
}): import('./types.js').NulthPolicyState {
  const dailyCapStroops = usdcToStroops(input.dailyCapUsdc)
  const witnessSecret = input.witnessSecret
  const ledgerSequence = input.ledgerSequence ?? 0
  if (!Number.isInteger(ledgerSequence) || ledgerSequence < 0) {
    throw new NulthConfigurationError(
      `Invalid ledgerSequence: expected a non-negative integer, received ${String(input.ledgerSequence)}`,
      { code: 'INVALID_LEDGER_SEQUENCE' },
    )
  }
  return {
    dailyCapStroops,
    allowlistCommitment: commitAllowlist(input.allowedPayees, witnessSecret),
    allowedPayees: input.allowedPayees,
    dailySpendStroops: 0n,
    dayBucket: dayBucket(ledgerSequence),
    witnessSecret,
    ...(input.expiryLedger !== undefined ? { expiryLedger: input.expiryLedger } : {}),
  }
}

export {
  authDigestFromEntry,
  commitAllowlist,
  commitDailyCap,
  dayBucket,
  hashPayee,
  DEFAULT_PROVER,
  ProverBackend,
  usdcToStroops,
}
