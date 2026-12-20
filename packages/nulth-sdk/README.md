# @kikis-app/nulth-sdk — Stub / Proof-of-Concept

**Status: STUB — not ready for production.**

This package provides an **insecure mock prover** (`insecureMockProof`) that computes a
SHA-512 digest as a placeholder. No real zero-knowledge proof is generated.

- The mock prover is only safe for **testnet** development.
- **`NulthClient` construction throws unless `network` is `'testnet'` and the prover
  is `'mock'`.** A missing or misspelled network (for example `'pubnet'`) and any
  other prover backend are rejected, because this package does not currently
  implement a production prover backend.
- The `mock` backend is deliberately not a cryptographic proof and must never be
  used for custody or policy enforcement.

See [Issue #143](https://github.com/winsznx/kikis-app/issues/143) for context.

## `paymentContextFromManifest` pricing assumptions

`paymentContextFromManifest` derives a payment context from a manifest. Its pricing
assumptions are:

- **Decimal scale:** `pricing.amount` is a **USDC decimal amount** (human-readable
  units, e.g. `"12.50"` for 12.50 USDC), not stroops. It is converted to stroops
  with `usdcToStroops(pricing.amount)` (USDC uses 7 decimal places).
- **Manifest subset consumed:** the helper reads only:
  - the root `asset_contract` field, and
  - a **single mode entry** (the mode being resolved), including its `pricing`.
- **Payee override:** if the selected mode entry specifies a payee override, that
  override takes precedence over the manifest-level payee when building the
  payment context.

Example fixture (local mode pricing with a payee override):

```json
{
  "asset_contract": "C...ASSET",
  "modes": {
    "standard": {
      "pricing": { "amount": "12.50" },
      "payee": "G...OVERRIDE"
    }
  }
}
```

For this fixture, `paymentContextFromManifest` resolves the `standard` mode, converts
`"12.50"` USDC to stroops via `usdcToStroops`, and uses `G...OVERRIDE` as the payee.
