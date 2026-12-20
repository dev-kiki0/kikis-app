import { describe, it, expect, vi } from 'vitest';
import { createNulthSigner, createScopedPaymentSigner, paymentContextFromManifest, createPolicyState } from '../signer';
import type { NulthSignerConfig, PaymentContext } from '../types';

function makeConfig(overrides: Partial<NulthSignerConfig> = {}): NulthSignerConfig {
  return {
    privateKey: '0x' + '11'.repeat(32),
    network: 'testnet',
    ...overrides,
  } as NulthSignerConfig;
}

function makeContext(index: number): PaymentContext {
  return {
    amount: BigInt(index + 1) * 1000n,
    payeeHash: ('0x' + index.toString(16).padStart(64, '0')) as `0x${string}`,
    nonce: BigInt(index),
  } as PaymentContext;
}

describe('createScopedPaymentSigner', () => {
  it('binds payment context immutably in closure scope', async () => {
    const config = makeConfig();
    const ctx = makeContext(1);
    const signer = createScopedPaymentSigner(config, ctx);

    const entry = await signer.signAuthEntry();

    expect(entry.paymentContext).toEqual(ctx);
    expect(entry.paymentContext.amount).toBe(ctx.amount);
    expect(entry.paymentContext.payeeHash).toBe(ctx.payeeHash);
  });

  it('does not mutate the shared config object', async () => {
    const config = makeConfig();
    const ctx = makeContext(2);
    const signer = createScopedPaymentSigner(config, ctx);

    await signer.signAuthEntry();

    expect((config as Record<string, unknown>).paymentContext).toBeUndefined();
  });

  it('is single-use and rejects a second signing call', async () => {
    const config = makeConfig();
    const signer = createScopedPaymentSigner(config, makeContext(3));

    await signer.signAuthEntry();

    await expect(signer.signAuthEntry()).rejects.toThrow();
  });

  it('runs 20 parallel payments without cross-contaminating contexts', async () => {
    const config = makeConfig();
    const contexts = Array.from({ length: 20 }, (_, i) => makeContext(i));

    const entries = await Promise.all(
      contexts.map((ctx) => createScopedPaymentSigner(config, ctx).signAuthEntry()),
    );

    expect(entries).toHaveLength(20);
    entries.forEach((entry, i) => {
      expect(entry.paymentContext.amount).toBe(contexts[i].amount);
      expect(entry.paymentContext.payeeHash).toBe(contexts[i].payeeHash);
      expect(entry.paymentContext.nonce).toBe(contexts[i].nonce);
    });

    // Ensure no two entries share the same context (no overwrite).
    const amounts = new Set(entries.map((e) => e.paymentContext.amount.toString()));
    expect(amounts.size).toBe(20);
  });

  it('keeps legacy createNulthSigner working with an explicit context argument', async () => {
    const config = makeConfig();
    const ctx = makeContext(7);
    const signer = createNulthSigner(config);

    const entry = await signer.signAuthEntry(ctx);

    expect(entry.paymentContext).toEqual(ctx);
  });

  it('legacy createNulthSigner still reads deprecated config.paymentContext', async () => {
    const ctx = makeContext(8);
    const config = makeConfig({ paymentContext: ctx } as Partial<NulthSignerConfig>);
    const signer = createNulthSigner(config);

    const entry = await signer.signAuthEntry();

    expect(entry.paymentContext).toEqual(ctx);
  });
});

describe('paymentContextFromManifest pricing assumptions', () => {
  // Documents the manifest subset consumed by paymentContextFromManifest:
  // - root `asset_contract` (USDC contract address)
  // - a single mode entry selected by mode id
  // - optional payee override on the mode entry
  // Pricing amounts are decimal USDC values (6 decimal places) and are
  // converted to stroops via usdcToStroops (1 USDC = 10_000_000 stroops).
  const manifest = {
    asset_contract: '0x' + 'aa'.repeat(32),
    modes: {
      standard: {
        pricing: { amount: '12.5' },
        payee: '0x' + 'bb'.repeat(32),
      },
    },
  };

  it('parses decimal USDC pricing into stroops and honors the payee override', () => {
    const ctx = paymentContextFromManifest(manifest as never, 'standard');

    // 12.5 USDC at 6 decimals -> 12_500_000 stroops.
    expect(ctx.amount).toBe(12_500_000n);
    // Payee override on the mode entry takes precedence over the root contract.
    expect(ctx.payeeHash).toBe('0x' + 'bb'.repeat(32));
  });

  it('throws a typed configuration error including the missing mode when pricing is absent', () => {
    expect(() => paymentContextFromManifest(manifest as never, 'premium')).toThrow(
      /premium/,
    );
  });
});

describe('createPolicyState ledger bucket validation', () => {
  it('accepts a valid day-bucket boundary ledger sequence', () => {
    const state = createPolicyState({ ledgerSequence: 17280 });

    expect(state.dayBucket).toBe(1);
  });

  it('rejects a fractional ledger sequence', () => {
    expect(() => createPolicyState({ ledgerSequence: 17280.5 })).toThrow(
      /ledgerSequence/i,
    );
  });

  it('rejects a negative ledger sequence', () => {
    expect(() => createPolicyState({ ledgerSequence: -1 })).toThrow(
      /ledgerSequence/i,
    );
  });
});
