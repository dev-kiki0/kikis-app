# Contributing to KikisApp

KikisApp moves real money on Stellar. The bar for a change is that it is verified, not that it looks right. This document is the short path to a PR that passes CI on the first try.

## Prerequisites

| Tool | Version | Why |
|---|---|---|
| Node | **>= 22** (CI: **22**) | `package.json` `engines.node` sets `>=22` (`wrangler` 4 refuses to run on Node 20); CI workflows pin `node-version: 22` in `actions/setup-node` |
| pnpm | **9.15.9** | pinned in `packageManager` |
| Rust | 1.94.1 | only for `contracts/` |

Node 20 is the single most common cause of a red build here. Check before anything else:

```bash
node --version   # must be v22 or newer (matches engines.node ">=22"; CI runs on Node 22)
```

Note the distinction between local support and CI:
- **Minimum supported (`package.json` → `engines.node: ">=22"`)**: Any Node 22+ major (such as Node 22 or 24) is accepted locally.
- **CI version (`.github/workflows/ci.yml`, `e2e.yml`, `release.yml`)**: `actions/setup-node` pins `node-version: 22`, so GitHub Actions specifically tests and builds on Node 22.

## Setup

```bash
pnpm install
pnpm --filter @kikis-app/nulth-sdk build
pnpm --filter @kikis-app/kikis-app build
```

**Build order matters and is not optional.** `@kikis-app/kikis-app` depends on `nulth-sdk`'s output, and several packages import `@kikis-app/kikis-app/schema`, which resolves to the SDK's built `dist/` rather than its source. Skipping these two builds produces `ERR_MODULE_NOT_FOUND` in tests that pass for everyone else.

## Verify before you push

One command runs the same things CI does, in the same order:

```bash
pnpm verify          # build + typecheck + tests + provider bundles
pnpm verify --fast   # build + typecheck only
```

Those are the only two accepted forms. Any other argument — a misspelled
flag, an extra argument, or `--fast` in a position it does not belong — is
rejected with a usage message and a nonzero exit before any checks run.

A **pre-push hook** runs `pnpm verify --fast` automatically. It is installed by
`pnpm install` (via `prepare`, which sets `core.hooksPath`), so you get it
without doing anything. Bypass with `git push --no-verify` when you need to.

The hook is not installed when `CI` is set, and it also skips itself when it
does run on GitHub Actions, since the CI workflow already runs the same checks.

It runs on push rather than on every commit deliberately: the check has to build
the SDK first, which is slow enough that a per-commit hook gets bypassed, and a
bypassed hook catches nothing. Pushing is the point where the work becomes
someone else's problem.

If you would rather run the steps individually:

```bash
# 1. Build the SDK packages first — consumers resolve their dist/ output
pnpm --filter @kikis-app/nulth-sdk build
pnpm --filter @kikis-app/kikis-app build

# 2. Types across every package
pnpm -r typecheck

# 3. Tests
pnpm --filter @kikis-app/kikis-app test
pnpm --filter @kikis-app/mcp-server test
pnpm --filter provider-a test
pnpm --filter provider-b test

# 4. Remaining builds — for the two providers this bundles a real Workers script
pnpm -r --filter '!@kikis-app/nulth-sdk' --filter '!@kikis-app/kikis-app' build

# 5. Contracts, only if you touched contracts/
cargo test --manifest-path contracts/agent-vault/Cargo.toml
cargo test --manifest-path contracts/agent-vault/Cargo.toml --features testutils
```

If all of that is green locally, CI will be green, with one exception noted below.

### A stale `dist/` will lie to you

Local `dist/` directories are gitignored but persist between branches, so a test can pass on your machine using output built from different code. When a test result surprises you:

```bash
rm -rf packages/*/dist apps/*/dist
pnpm --filter @kikis-app/nulth-sdk build && pnpm --filter @kikis-app/kikis-app build
```

### Cloudflare Workers changes

`apps/provider-a` and `apps/provider-b` are Cloudflare Workers. Their `build` script is `wrangler deploy --dry-run`, which bundles but deploys nothing and **needs no Cloudflare credentials** — it works in CI and on a fresh clone.

To run one locally:

```bash
cd apps/provider-a
cp .dev.vars.example .dev.vars   # fill in a throwaway testnet key
pnpm dev
```

`.dev.vars` is gitignored. Never put a secret in `wrangler.jsonc`; it is committed. Real secrets are set with `wrangler secret put` by a maintainer.

Adding a dependency to a provider is the highest-risk change in this repo. The Workers runtime rejects `eval` and `new Function`, which is why `ajv` validates manifests in a **test** rather than at startup. Always confirm your dependency bundles:

```bash
pnpm --filter provider-a build   # fails loudly if the dep is Workers-hostile
```

### Web dashboard

`apps/web` needs `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. `cp apps/web/.env.example apps/web/.env.local` — the template ships the public testnet Supabase project, so a plain copy gives a working dashboard. See `apps/web/README.md`.

## Standards

These are enforced in review, not by a linter, so please self-check:

- **No `as any`, `@ts-ignore`, or `@ts-expect-error`.** If a cast seems necessary to compile, that is usually the type telling you something real — say so on the PR instead of silencing it. Several open issues exist precisely because casts hid a bug.
- **No empty `catch` blocks.**
- **Money is integers.** Use the helpers in `packages/sdk/src/internal/usdc.ts`. Do not hand-roll decimal parsing or accumulate amounts as floats.
- **Match the surrounding code.** Comment density, naming, and structure should be indistinguishable from the file you are editing.
- **Fix minimally.** A bugfix PR should not also refactor.

## Tests

Follow the existing style: `#given` / `#when` / `#then` comments, one logical assertion per test, descriptive names. Cover the failure path, not just the happy one.

The provider `test` script (`tsx --test "src/**/*.test.ts"`) discovers more than manifest shape. It also runs the Worker request tests and the session-writer / Durable Object recovery tests, so request and settlement changes have local coverage:

- **Manifest shape** — `apps/provider-*/src/manifest.test.ts` validates the manifest against the schema with `ajv`.
- **Worker request behavior** — the `*.test.ts` files under `apps/provider-*/src/` exercise the request handler (challenge, verification, and error paths) against the Worker entrypoint.
- **Session writer / Durable Object recovery** — the `ChannelSession` and session-writer tests cover persistence and recovery of in-flight sessions.

Run them with `pnpm --filter provider-a test` (or `provider-b`). These are local checks only: they do not touch a live Stellar account or settle real payments. If your change touches the payment path, say on the PR how you verified it — a `curl` against `pnpm dev` showing the 402 challenge is worth more than a green unit test here.

## Opening a PR

1. Branch from `main`.
2. Add a changeset if you changed anything under `packages/` — `pnpm changeset`. Without one, your change ships no version bump.
3. Reference the issue (`Closes #123`).
4. Describe how you verified it. Paste real output.

If a maintainer pushes a fix-up to your branch, it is because the wave is time-boxed, not a comment on your work. The reasoning will be in the commit message.

## Issues that need a maintainer

Some issues cannot be completed by a contributor alone, because they need credentials or settings no fork has. These are labelled **`needs-maintainer`**. You can still do the code, but say so on the PR and a maintainer will finish the deploy or migration step.

Typically that means:

- applying a Supabase migration (no public database access)
- deploying a Worker or attaching a hostname (needs `CLOUDFLARE_API_TOKEN`)
- anything requiring `AGENT_SECRET` or a funded testnet account
- repository or organisation settings

## Getting help

Comment on the issue. A partial PR with a clear question beats a silent stall.
