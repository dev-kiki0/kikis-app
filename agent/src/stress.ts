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
import type { KikisAppClient } from '@kikis-app/kikis-app'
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

/**
 * Marker used in reports when a phase has no qualifying successful samples.
 * Distinct from a numeric zero so an all-failed phase cannot be mistaken for
 * an instantaneous successful benchmark.
 */
export const UNAVAILABLE = 'n/a'

export type LatencyValue = number | typeof UNAVAILABLE

function pct(sorted: number[], p: number): LatencyValue {
  if (!sorted.length) return UNAVAILABLE
  return Math.round(sorted[Math.ceil((p / 100) * sorted.length) - 1]!)
}

export function stats(samples: Sample[], phase: Phase) {
  const hits = samples.filter((s) => s.phase === phase)
  const ok = hits.filter((s) => s.ok).map((s) => s.ms).sort((a, b) => a - b)
  return {
    phase,
    n: hits.length,
    successPct: hits.length ? Math.round((ok.length / hits.length) * 100) : 0,
    p50: pct(ok, 50),
    p95: pct(ok, 95),
    p99: pct(ok, 99),
    min: ok.length ? ok[0]! : UNAVAILABLE,
    max: ok.length ? ok[ok.length - 1]! : UNAVAILABLE,
  }
}

type GetResult =
  | { ok: true; status: number; ms: number }
  | { ok: false; status: null; ms: number; error: string }

async function get(url: string): Promise<GetResult> {
  const t0 = t()
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    return { ok: true, status: r.status, ms: t() - t0 }
  } catch (err) {
    return { ok: false, status: null, ms: t() - t0, error: errorName(err) }
  }
}

function probeSample(phase: Phase, r: GetResult, expectedStatus: number): Sample {
  if (!r.ok) {
    return sample(phase, r.ms, false, `TransportError: ${r.error}`)
  }
  const matched = r.status === expectedStatus
  return sample(phase, r.ms, matched, matched ? undefined : `HTTP ${r.status}`)
}

export interface HealthStatus {
  status: number
  network?: string
}

export interface StressClient {
  pay: KikisAppClient['pay']
  openSession: KikisAppClient['openSession']
}

export interface StressRunnerDeps {
  walletNetwork: 'testnet' | 'mainnet'
  agentSecret: string
  commitmentSecret: string
  providerAUrl: string
  providerBUrl: string
  concurrentAgents: number
  paymentsPerSession: number
  getHealth: (baseUrl: string) => Promise<HealthStatus>
  probe: (providerAUrl: string, providerBUrl: string) => Promise<Sample[]>
  createClient: (opts: {
    wallet: Keypair
    network: 'testnet' | 'mainnet'
    commitmentSecret?: string
  }) => StressClient | Promise<StressClient>
  log: (...values: unknown[]) => void
  logError: (...values: unknown[]) => void
  writeOutputs: boolean
  exitOnFailure: boolean
}

/**
 * Compare provider health network reports against the configured wallet
 * network and each other, returning human-readable warnings for any mismatch.
 */
export function detectNetworkDiscrepancies(
  walletNetwork: 'testnet' | 'mainnet',
  healthA: HealthStatus,
  healthB: HealthStatus,
): string[] {
  const warnings: string[] = []
  if (healthA.network && healthA.network !== walletNetwork) {
    warnings.push(
      `Warning: Provider A reported network "${healthA.network}", which disagrees with wallet network "${walletNetwork}".`,
    )
  }
  if (healthB.network && healthB.network !== walletNetwork) {
    warnings.push(
      `Warning: Provider B reported network "${healthB.network}", which disagrees with wallet network "${walletNetwork}".`,
    )
  }
  if (
    healthA.network &&
    healthB.network &&
    healthA.network !== healthB.network
  ) {
    warnings.push(
      `Warning: Provider A network ("${healthA.network}") disagrees with Provider B network ("${healthB.network}").`,
    )
  }
  return warnings
}

async function getHealth(baseUrl: string): Promise<HealthStatus> {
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

// ── Probe mode ───────

/* … truncated 2519 chars — edit only what you need near the top … */
