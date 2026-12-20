/**
 * agent/src/stress.ts
 *
 * KikisApp stress harness. Runs in three modes:
 *
 *   probe        — always. Unauthenticated GETs against both deployed providers:
 *                  the signed manifest, and an unpaid request to each paid route.
 *                  This is the only phase that runs concurrently: CONCURRENT_AGENTS
 *                  probe agents fire in parallel, each issuing the unpaid probes.
 *   paid         — when AGENT_SECRET is set. Real x402 and mpp-charge payments.
 *                  Runs sequentially with a single SDK client — one paid call at
 *                  a time, in a fixed order (all x402, then all mpp-charge).
 *   paid+session — when AGENT_SECRET and COMMITMENT_SECRET are both set. Opens a
 *                  real mpp-session against provider-b, streams vouchers, closes.
 *                  Also sequential on the same single SDK client.
 *
 * Every sample's `ok` comes from an HTTP status or an SDK result — nothing is
 * simulated. The report is written to docs/STRESS_TEST.md and the raw samples to
 * docs/stress-results/latest.json, both relative to the repo root (the script
 * runs from the agent/ workspace, so paths are resolved from this file).
 *
 * Run from the repo root:
 *   pnpm stress:test
 */

import fs from 'node:fs'
import path from 'node:path'
import { format } from 'node:util'
import { fileURLToPath } from 'node:url'
import { Keypair } from '@stellar/stellar-sdk'
import { KikisAppClient } from '@kikis-app/kikis-app'
import { sanitizeSecrets } from './sanitize-secrets.js'

// ── Paths ────────────────────────────────────────────────────────────────────
// Resolve output paths from this file so a filtered pnpm run (cwd = agent/)
// still writes to the repo root.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DOCS_DIR = path.join(REPO_ROOT, 'docs')
const RESULTS_DIR = path.join(DOCS_DIR, 'stress-results')

// ── Config ───────────────────────────────────────────────────────────────────
const RAW_STELLAR_NETWORK = process.env['STELLAR_NETWORK'] ?? 'testnet'
if (RAW_STELLAR_NETWORK !== 'testnet' && RAW_STELLAR_NETWORK !== 'mainnet') {
  logError(
    `STELLAR_NETWORK must be "testnet" or "mainnet", got "${RAW_STELLAR_NETWORK}"`,
  )
  process.exit(1)
}
const STELLAR_NETWORK: 'testnet' | 'mainnet' = RAW_STELLAR_NETWORK
const AGENT_SECRET = process.env['AGENT_SECRET'] ?? ''
const COMMITMENT_SECRET = process.env['COMMITMENT_SECRET'] ?? ''
const PROVIDER_A_URL = (process.env['PROVIDER_A_URL'] ?? 'http://localhost:3001').replace(/\/$/, '')
const PROVIDER_B_URL = (process.env['PROVIDER_B_URL'] ?? 'http://localhost:3002').replace(/\/$/, '')

/**
 * Read a positive whole-count setting from the environment. Unset values fall
 * back to `defaultValue`; anything else must be a run of digits greater than
 * zero. Invalid input fails fast, naming the setting, before any provider call.
 */
export function readPositiveCount(
  name: string,
  defaultValue: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[name]
  if (raw === undefined) return defaultValue
  if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
    logError(`${name} must be a positive whole number, got "${raw}"`)
    process.exit(1)
  }
  return Number(raw)
}

const CONCURRENT_AGENTS = readPositiveCount('CONCURRENT_AGENTS', 50)
const PAYMENTS_PER_SESSION = readPositiveCount('PAYMENTS_PER_SESSION', 10)

// ── Types ────────────────────────────────────────────────────────────────────
// The phase inventory is the single source of truth for every stress phase:
// it is declared first, and the `Phase` type is derived from it. The union
// and the array the reporter walks to detect missing phases can therefore
// never drift — a phase can only enter the type through the inventory, so
// reporting cannot silently skip a phase that the union names but the array
// omits.
const ALL_PHASES = [
  'manifest-get',
  'stream-unpaid',
  'price-unpaid',
  'x402-paid',
  'mpp-charge-paid',
  'session-open',
  'session-voucher',
  'session-close',
] as const

type Phase = (typeof ALL_PHASES)[number]

type ForceMode = 'x402' | 'mpp-charge'

interface Sample {
  phase: Phase
  ms: number
  ok: boolean
  error?: string
}

// ── Helpers ──────────────────────────────────────────────────────────────────
const t = () => performance.now()

function log(...values: unknown[]): void {
  console.log(sanitizeSecrets(format(...values)))
}

function logError(...values: unknown[]): void {
  console.error(sanitizeSecrets(format(...values)))
}

function sample(phase: Phase, ms: number, ok: boolean, error?: string): Sample {
  return error ? { phase, ms, ok, error } : { phase, ms, ok }
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'UnknownError'
}

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  return Math.round(sorted[Math.ceil((p / 100) * sorted.length) - 1]!)
}

function stats(samples: Sample[], phase: Phase) {
  const hits = samples.filter((s) => s.phase === phase)
  const ok = hits.filter((s) => s.ok).map((s) => s.ms).sort((a, b) => a - b)
  return {
    phase,
    n: hits.length,
    successPct: hits.length ? Math.round((ok.length / hits.length) * 100) : 0,
    p50: pct(ok, 50),
    p95: pct(ok, 95),
    p99: pct(ok, 99),
    min: ok[0] ?? 0,
    max: ok[ok.length - 1] ?? 0,
  }
}

async function get(url: string): Promise<{ status: number; ms: number }> {
  const t0 = t()
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    return { status: r.status, ms: t() - t0 }
  } catch {
    return { status: 0, ms: t() - t0 }
  }
}

async function getHealth(baseUrl: string): Promise<{ status: number; network?: string }> {
  try {
    const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(15_000) })
    if (!r.ok) return { status: r.status }
    const body = (await r.json()) as { network?: unknown }
    return typeof body.network === 'string'
      ? { status: r.status, network: body.network }
      : { status: r.status }
  } catch {
    return { status: 0 }
  }
}

// ── Probe mode ───────────────────────────────────────────────────────────────
async function probeAgent(): Promise<Sample[]> {
  const out: Sample[] = []

  {
    const r = await get(`${PROVIDER_B_URL}/.well-known/kikis-app.json`)
    out.push(sample('manifest-get', r.ms, r.status === 200, r.status === 200 ? undefined : `HTTP ${r.status}`))
  }

  {
    // The paid route must answer an unpaid request with exactly 402.
    const r = await get(`${PROVIDER_B_URL}/stream/orderbook`)
    out.push(sample('stream-unpaid', r.ms, r.status === 402, r.status === 402 ? undefined : `HTTP ${r.status}`))
  }

  {
    const r = await get(`${PROVIDER_A_URL}/price`)
    out.push(sample('price-unpaid', r.ms, r.status === 402, r.status === 402 ? undefined : `HTTP ${r.status}`))
  }

  return out
}

// ── Paid mode ────────────────────────────────────────────────────────────────
async function paidCall(
  client: KikisAppClient,
  url: string,
  forceMode: ForceMode,
  phase: Phase,
): Promise<Sample> {
  const t0 = t()
  try {
    const result = await client.pay(url, { forceMode })
    const ok = result.txHash != null
    return sample(phase, t() - t0, ok, ok ? undefined : 'NullTxHash')
  } catch (err) {
    return sample(phase, t() - t0, false, errorName(err))
  }
}

async function runPaid(client: KikisAppClient): Promise<Sample[]> {
  const out: Sample[] = []
  for (let i = 0; i < PAYMENTS_PER_SESSION; i++) {
    out.push(await paidCall(client, `${PROVIDER_A_URL}/price`, 'x402', 'x402-paid'))
  }
  for (let i = 0; i < PAYMENTS_PER_SESSION; i++) {
    out.push(await paidCall(client, `${PROVIDER_A_URL}/price`, 'mpp-charge', 'mpp-charge-paid'))
  }
  return out
}

// ── Session mode ─────────────────────────────────────────────────────────────
async function runSession(client: KikisAppClient): Promise<Sample[]> {
  const out: Sample[] = []

  type Session = Awaited<ReturnType<KikisAppClient['openSession']>>
  let session: Session | undefined

  const tOpen = t()
  try {
    session = await client.openSession(`${PROVIDER_B_URL}/stream/orderbook`)
    out.push(sample('session-open', t() - tOpen, true))
  } catch (err) {
    out.push(sample('session-open', t() - tOpen, false, errorName(err)))
  }

  if (!session) return out
  const open = sess

/* … truncated 5732 chars — edit only what you need near the top … */
