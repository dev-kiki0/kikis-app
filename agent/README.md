# KikisApp Reference Agent

Autonomous reference agent demonstrating multi-mode micropayments (`x402`, `mpp-charge`, and `mpp-session`) over the Stellar network using `@kikis-app/kikis-app`.

## Overview

The agent executes the full autonomous payment workflow:
1. **Initialize**: Derive agent keypair, check Horizon USDC balance & trustline.
2. **x402 Discrete Query**: Execute forced `x402` micropayment against Provider A `/price`.
3. **MPP Charge Query**: Execute natural mode selection (`mpp-charge`) against Provider A `/price`.
4. **MPP Session Streaming**: Stream 50 SSE events from Provider B `/stream/orderbook` via 50 off-chain vouchers, then settle on-chain with the `close` transaction. The payment channel is **pre-deployed and funded before the agent runs** (see [Prerequisites](#prerequisites)), so the demo does not issue an `open` transaction.
5. **Policy Rejection**: Demonstrate local pre-payment spend cap enforcement without broadcasting any transaction to Stellar Horizon.

## Prerequisites

Channel provisioning is a **prerequisite**, not part of the demo run. Before starting the agent, the `mpp-session` channel with Provider B must already be deployed and funded on-chain. Because the channel is pre-deployed, the session handle returned by the SDK reports `openTxHash: null` — the client never issues the channel-open transaction and therefore has no hash for it.

## Expected Transaction Output

During a run, the demo emits only the settlement transaction for the streaming session. The reference runner's session logs look like:

```
[mpp-session] channel: C... (pre-deployed)
[mpp-session] openTxHash: null
[mpp-session] vouchers: 50 off-chain
[mpp-session] closeTxHash: <close/settle transaction hash>
```

- `openTxHash: null` — the channel was provisioned before the agent ran; no open transaction is broadcast by the demo.
- `closeTxHash` — the on-chain `close`/settle transaction emitted by the demo session.

## Stress Harness Concurrency

The stress harness (`agent/src/stress.ts`) runs multiple probe agents concurrently, but **concurrency applies only to unpaid probes**. Paid requests and session operations are executed sequentially through a single SDK client.

- **Unpaid probes**: `CONCURRENT_AGENTS` probe agents run in parallel (`Array.from({ length: CONCURRENT_AGENTS }, () => probeAgent())`). These probes do not spend funds.
- **Paid requests**: Executed one at a time, in order, using the single shared SDK client.
- **Session operations**: Also sequential on that same single client.

So a run with multiple probe agents still produces the same count and order of paid calls as a single-client flow — the extra concurrency only increases the number of unpaid probes, not the number or ordering of paid requests.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `AGENT_SECRET` | Required | Stellar secret key (starts with `S...`) |
| `STELLAR_NETWORK` | `testnet` | Stellar network (`testnet` or `mainnet`) |
| `PROVIDER_A_URL` | `http://localhost:3001` | URL for discrete price provider |
| `PROVIDER_B_URL` | `http://localhost:3002` | URL for streaming orderbook provider |
| `AGENT_DAILY_CAP_USDC` | `0.002` | Daily spending cap in USDC |
| `AGENT_SPEND_STORE_PATH` | `~/.kikis-app/spend.json` | Path to persistent file spend store |
| `COMMITMENT_SECRET` | Optional | Ed25519 commitment secret key for `mpp-session` (required for the full demo) |

## Commitment Key

`COMMITMENT_SECRET` is an Ed25519 secret key used to sign off-chain vouchers for `mpp-session` streaming.

- **Discrete-only usage** (`x402` / `mpp-charge`): the commitment secret is not needed. You can run the discrete steps without setting it.
- **Full demo**: step 4 opens a streaming session, and the SDK requires a commitment secret at session initialization. Without it, the demo reaches an SDK initialization error (`commitmentSecret is required ... for mpp-session mode`) at the `mpp-session` step.

When running the full demo, set `COMMITMENT_SECRET` to a key whose corresponding commitment public key is configured on the provider side. Use non-production keys for local testing, and never commit a real key or print its value.

## Spend Cap & Store Durability

> [!WARNING]
> **Production Safety Warning**:
> By default, initializing `KikisAppClient` without a `spendStore` parameter uses `InMemorySpendStore`.
> An in-memory spend cap resets to zero on every process restart, OOM kill, or container redeploy, which allows spend limits to be bypassed across runs.
>
> **Do not rely on an in-memory spend cap in production.**
> Always pass a durable `SpendStore` (such as `FileSpendStore` pointing to disk, Redis, or SQL) via `spendStore` in `KikisAppClientConfig`:
>
> ```typescript
> import { homedir } from 'node:os'
> import { join } from 'node:path'
> import { KikisAppClient, FileSpendStore } from '@kikis-app/kikis-app'
>
> const client = new KikisAppClient({
>   wallet: keypair,
>   network: 'testnet',
>   spendCap: { daily: '10.0', asset: 'USDC' },
>   spendStore: new FileSpendStore(join(homedir(), '.kikis-app', 'spend.json')),
> })
> ```

## Daily Allowance Reset: Ledger Buckets vs. UTC Midnight

There are two independently measured daily allowances, and they do **not** reset at the same moment:

- **Vault allowance (on-chain)** — `get_daily_spend` in `contracts/agent-vault/src/lib.rs` divides the ledger sequence into fixed buckets. The vault's daily spend allowance resets when the ledger sequence crosses into the next bucket, i.e. at a **ledger boundary**, not at wall-clock time.
- **Agent local cap (off-chain)** — the local spend store keys usage by ISO date, so the agent's daily cap resets at **UTC midnight** (`00:00:00Z`).

Because ledger close times drift relative to wall-clock time, the two resets can occur in either order. This creates a mismatch window in which one allowance has reset while the other has not:

- **Ledger boundary first**: the vault bucket rolls over before UTC midnight, so the vault allows new spend while the agent's local cap is still exhausted for the current UTC date.
- **UTC midnight first**: the agent's local cap resets at `00:00:00Z` while the vault is still in the previous ledger bucket, so the vault may still reject spend until the next ledger boundary.

Example (illustrative):

```
Ledger bucket N covers ledgers 1000–1999; bucket N+1 starts at ledger 2000.

- 23:58:00Z  ledger 1998  -> vault bucket N,   agent date 2026-01-01
- 00:01:00Z  ledger 2001  -> vault bucket N+1, agent date 2026-01-02
  (both reset here; but if ledger 2000 closed at 23:59:30Z, the vault
   resets ~30s before UTC midnight, leaving a mismatch window)
```

Operators should treat the two allowances as separate limits: the vault enforces its bucket on-chain, while the agent enforces its UTC-day cap locally. Do not assume a single reset instant for both.

## Running the Agent

```bash
pnpm --filter agent dev
```


## Manual session recovery

`recover-sessions` is a one-shot maintenance command for settling orphaned
streaming sessions. Run it only after stopping the normal agent runner:

```bash
SUPABASE_URL=https://<project>.supabase.co \
SUPABASE_SERVICE_KEY=<service-role-key> \
STELLAR_NETWORK=testnet \
pnpm --filter agent recover-sessions
```

Required settings:
- `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` — mandatory. The command exits with
  a fatal error if either is missing.
- `STELLAR_NETWORK` — optional; defaults to the script's resolved network and
  must be a supported recovery network.

The summary printed at the end has these counters:

| Counter | Meaning |
|---|---|
| `Orphaned sessions found` | Candidate sessions with no live owner |
| `Successfully recovered` | Sessions settled on-chain |
| `Skipped (incomplete data)` | Candidates missing data needed to settle |
| `Failed` | Settlements that errored; per-channel reasons are listed below the summary |

A non-zero `Failed` count makes the command exit with errors even when other
sessions recovered, so check the printed reasons before retrying.
