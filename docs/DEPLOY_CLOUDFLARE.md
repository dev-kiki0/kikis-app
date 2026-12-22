# Cloudflare Workers deployment

Provider A and Provider B are deployed as Cloudflare Workers.

## Secrets and environment configuration

Before deploying, create each provider's `.dev.vars` file by copying `.dev.vars.example` and filling in real values. These files are gitignored and must never be committed to version control:

```bash
cp apps/provider-a/.dev.vars.example apps/provider-a/.dev.vars
cp apps/provider-b/.dev.vars.example apps/provider-b/.dev.vars
```

### Required secrets

- **Provider A (`apps/provider-a/.dev.vars`)**:
  - `STELLAR_PAYEE_SECRET`: Secret key for signing payouts and settlements.
  - `STELLAR_PAYEE_ADDRESS`: Corresponding public key.
  - `OPENZEPPELIN_API_KEY`: API key for gasless transaction sponsorship.
  - `USDC_ASSET_CONTRACT`: Address of the USDC asset contract on the target network. (*Note: Not in `.dev.vars.example`; add this before bulk upload, as Provider A requires it on mainnet.*)
  - `SUPABASE_URL` *(optional)*: Database URL if using the registry.
  - `SUPABASE_SERVICE_KEY` *(optional)*: Service key for Supabase registry access.

- **Provider B (`apps/provider-b/.dev.vars`)**:
  - `STELLAR_PAYEE_SECRET`: Secret key for signing settlements.
  - `STELLAR_PAYEE_ADDRESS`: Corresponding public key.
  - `CHANNEL_CONTRACT_ID`: Deployed state channel contract ID.
  - `COMMITMENT_PUBLIC_KEY`: Commitment signer public key (*required; the `ChannelSession` Durable Object throws without it*).
  - `USDC_ASSET_CONTRACT`: Address of the USDC asset contract on the target network. Already present in `.dev.vars.example`; fill it in for mainnet (`STELLAR_NETWORK=mainnet`), where the provider refuses to serve without it. On testnet it may be left unset, falling back to the testnet USDC SAC.
  - `SUPABASE_URL` *(optional)*: Database URL if using the registry.
  - `SUPABASE_SERVICE_KEY` *(optional)*: Service key for Supabase registry access.

Non-secret environment variables (such as `STELLAR_NETWORK` and `PUBLIC_BASE_URL`) live directly in each provider's `wrangler.jsonc`.

When `SUPABASE_URL` is configured, apply the database migrations in [supabase/migrations/](../supabase/migrations/) to your Supabase project. Note that `providers.base_url` has a global `UNIQUE` constraint across all networks (`supabase/migrations/001_init.sql`), so operators deploying both `testnet` and `mainnet` against the same registry must assign a distinct `PUBLIC_BASE_URL` per network (see [docs/MAINNET_DEPLOYMENT.md](MAINNET_DEPLOYMENT.md#provider-registry-providers-table-url-uniqueness-across-networks)).

### Settlement cache and persistence (Provider A)

Provider A's payment middleware relies on a `SeenTxStore` to deduplicate retried settlement requests:

- **With Supabase (`SupabaseSeenTxStore`)**: When `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`) are configured and the middleware is wired to `SupabaseSeenTxStore` (with migrations `003_settlement_idempotency` and `006_settlement_replay_limit` applied), settlement idempotency records are persisted in Postgres with read-your-writes consistency across all Cloudflare Worker isolates. A retried payment that lands on a different isolate or after an isolate restart is still recognized and replayed rather than settled twice.
- **Without Supabase (`InMemorySeenTxStore` fallback)**: When Supabase is omitted — or when `apps/provider-a/src/worker.ts` constructs `createPaymentMiddleware` without an explicit `seenTxStore` — the middleware falls back to `InMemorySeenTxStore`. This cache is **isolate-local and non-durable**: entries live only in the memory of the current Worker isolate (FIFO-bounded to 10,000 entries) and are lost on isolate restart, cold start, or when a retry is routed to a different isolate. Use the in-memory fallback only for local development or testnet demos; production and mainnet deployments should configure Supabase (`SupabaseSeenTxStore`) or another durable `SeenTxStore`.

### Scheduled triggers

Provider B registers a `*/15 * * * *` cron trigger in its `wrangler.jsonc`. When deployed, Cloudflare Workers triggers this schedule every 15 minutes to forward periodic settlement reconciliation to the `ChannelSession` Durable Object.

## Deployment steps

From the repository root, upload secrets and deploy both Workers using `pnpm --filter`:

```bash
pnpm install --frozen-lockfile
pnpm --filter provider-a exec wrangler secret bulk .dev.vars
pnpm --filter provider-a run deploy
pnpm --filter provider-b exec wrangler secret bulk .dev.vars
pnpm --filter provider-b run deploy
```

> **Note**: `pnpm --filter <pkg> exec` executes in the package directory so `wrangler` resolves that package's local `wrangler.jsonc` and `.dev.vars`. `run deploy` ensures pnpm invokes the package's deploy script rather than pnpm's built-in `pnpm deploy` command.

## Verification

Verify deployments with health and metadata queries:

```bash
curl -fsS https://api-a.kikis-app.xyz/health
curl -fsS https://api-b.kikis-app.xyz/.well-known/kikis-app.json
```

## Related guides

- [docs/MAINNET_DEPLOYMENT.md](MAINNET_DEPLOYMENT.md) (Section 7: Step-by-step mainnet rollout and individual secret management)
- [docs/PROVIDER_REDEPLOY_ORDERING.md](PROVIDER_REDEPLOY_ORDERING.md) (Zero-downtime provider redeployment ordering)
