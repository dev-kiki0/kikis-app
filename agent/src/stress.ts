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

// ── Probe mode ───────────────────────────────────────────────────────────────
export async function probeAgent(
  providerAUrl = PROVIDER_A_URL,
  providerBUrl = PROVIDER_B_URL,
): Promise<Sample[]> {
  const out: Sample[] = []

  {
    const r = await get(`${providerBUrl}/.well-known/kikis-app.json`)
    out.push(probeSample('manifest-get', r, 200))
  }

  {
    // The paid route must answer an unpaid request with exactly 402.
    const r = await get(`${providerBUrl}/stream/orderbook`)
    out.push(probeSample('stream-unpaid', r, 402))
  }

  {
    const r = await get(`${providerAUrl}/price`)
    out.push(probeSample('price-unpaid', r, 402))
  }

  return out
}

// ── Paid mode ────────────────────────────────────────────────────────────────
async function paidCall(
  client: StressClient,
  url: string,
  forceMode: ForceMode,
  phase: Phase,
): Promise<Sample> {
  const t0 = t()
  try {
    const result = await client.pay(url, { forceMode })
    if (result.txHash == null) {
      return sample(phase, t() - t0, false, 'NullTxHash')
    }
    if (result.mode !== forceMode) {
      return sample(
        phase,
        t() - t0,
        false,
        `ModeMismatch(expected=${forceMode},actual=${result.mode})`,
      )
    }
    return sample(phase, t() - t0, true)
  } catch (err) {
    return sample(phase, t() - t0, false, errorName(err))
  }
}

async function runPaid(
  client: StressClient,
  providerAUrl = PROVIDER_A_URL,
  paymentsPerSession = PAYMENTS_PER_SESSION,
): Promise<Sample[]> {
  const out: Sample[] = []
  for (let i = 0; i < paymentsPerSession; i++) {
    out.push(await paidCall(client, `${providerAUrl}/price`, 'x402', 'x402-paid'))
  }
  for (let i = 0; i < paymentsPerSession; i++) {
    out.push(await paidCall(client, `${providerAUrl}/price`, 'mpp-charge', 'mpp-charge-paid'))
  }
  return out
}

// ── Session mode ─────────────────────────────────────────────────────────────
async function runSession(
  client: StressClient,
  providerBUrl = PROVIDER_B_URL,
  paymentsPerSession = PAYMENTS_PER_SESSION,
): Promise<Sample[]> {
  const out: Sample[] = []

  type Session = Awaited<ReturnType<StressClient['openSession']>>
  let session: Session | undefined

  const tOpen = t()
  try {
    session = await client.openSession(`${providerBUrl}/stream/orderbook`)
    out.push(sample('session-open', t() - tOpen, true))
  } catch (err) {
    out.push(sample('session-open', t() - tOpen, false, errorName(err)))
  }

  if (!session) return out
  const open = session

  let vouchers = 0
  let last = t()
  try {
    for await (const _item of open.stream()) {
      const now = t()
      out.push(sample('session-voucher', now - last, true))
      last = now
      if (++vouchers >= paymentsPerSession) break
    }
  } catch (err) {
    out.push(sample('session-voucher', t() - last, false, errorName(err)))
  } finally {
    const tClose = t()
    try {
      const close = await open.close()
      const closed = close.closeTxHash != null
      out.push(sample('session-close', t() - tClose, closed, closed ? undefined : 'NullTxHash'))
    } catch (err) {
      out.push(sample('session-close', t() - tClose, false, errorName(err)))
    }
  }

  return out
}

// ── Main ─────────────────────────────────────────────────────────────────────
export async function runStress(
  overrides: Partial<StressRunnerDeps> = {},
): Promise<{
  network: string
  discrepancies: string[]
  samples: Sample[]
  wallMs: number
  report: string
}> {
  const walletNetwork = overrides.walletNetwork ?? STELLAR_NETWORK
  const agentSecret = overrides.agentSecret ?? AGENT_SECRET
  const commitmentSecret = overrides.commitmentSecret ?? COMMITMENT_SECRET
  const providerAUrl = overrides.providerAUrl ?? PROVIDER_A_URL
  const providerBUrl = overrides.providerBUrl ?? PROVIDER_B_URL
  const concurrentAgents = overrides.concurrentAgents ?? CONCURRENT_AGENTS
  const paymentsPerSession = overrides.paymentsPerSession ?? PAYMENTS_PER_SESSION
  const fetchHealth = overrides.getHealth ?? getHealth
  const probe = overrides.probe ?? probeAgent
  const createClient =
    overrides.createClient ??
    (async (opts: {
      wallet: Keypair
      network: 'testnet' | 'mainnet'
      commitmentSecret?: string
    }) => {
      const { KikisAppClient } = await import('@kikis-app/kikis-app')
      return new KikisAppClient(opts)
    })
  const outLog = overrides.log ?? log
  const errLog = overrides.logError ?? logError
  const writeOutputs = overrides.writeOutputs ?? true
  const exitOnFailure = overrides.exitOnFailure ?? true

  // Initial /health metadata probes run before the timed stress wall clock.
  const healthB = await fetchHealth(providerBUrl)
  const healthA = await fetchHealth(providerAUrl)
  const network = healthB.network ?? walletNetwork

  const discrepancies = detectNetworkDiscrepancies(walletNetwork, healthA, healthB)
  for (const warning of discrepancies) {
    errLog(warning)
  }

  const paidEnabled = agentSecret !== ''
  const sessionEnabled = paidEnabled && commitmentSecret !== ''
  const mode = sessionEnabled ? 'paid+session' : paidEnabled ? 'paid' : 'probe'

  outLog(`\nKikisApp stress test — mode=${mode}, agents=${concurrentAgents}\n`)

  const notRun: Array<{ phase: Phase; reason: string }> = []
  const all: Sample[] = []

  const wall0 = t()

  const settled = await Promise.allSettled(
    Array.from({ length: concurrentAgents }, () => probe(providerAUrl, providerBUrl)),
  )
  for (const r of settled) {
    if (r.status === 'fulfilled') all.push(...r.value)
    else all.push(sample('manifest-get', 0, false, errorName(r.reason)))
  }

  if (paidEnabled) {
    const client = await createClient({
      wallet: Keypair.fromSecret(agentSecret),
      network: walletNetwork,
      commitmentSecret: commitmentSecret || undefined,
    })
    all.push(...(await runPaid(client, providerAUrl, paymentsPerSession)))
    if (sessionEnabled) {
      all.push(...(await runSession(client, providerBUrl, paymentsPerSession)))
    } else {
      const reason = 'COMMITMENT_SECRET not set'
      notRun.push(
        { phase: 'session-open', reason },
        { phase: 'session-voucher', reason },
        { phase: 'session-close', reason },
      )
    }
  } else {
    const paidReason = 'AGENT_SECRET not set'
    notRun.push(
      { phase: 'x402-paid', reason: paidReason },
      { phase: 'mpp-charge-paid', reason: paidReason },
    )
    const sessionReason = 'AGENT_SECRET and COMMITMENT_SECRET not set'
    notRun.push(
      { phase: 'session-open', reason: sessionReason },
      { phase: 'session-voucher', reason: sessionReason },
      { phase: 'session-close', reason: sessionReason },
    )
  }

  const wallMs = t() - wall0

  // Any enabled phase that produced no samples (e.g. openSession failed before
  // the stream) is reported as not run, so the report never implies coverage.
  for (const phase of ALL_PHASES) {
    if (all.some((s) => s.phase === phase)) continue
    if (notRun.some((n) => n.phase === phase)) continue
    notRun.push({ phase, reason: 'no samples recorded' })
  }

  const ranPhases = ALL_PHASES.filter((p) => all.some((s) => s.phase === p))
  const table = ranPhases.map((p) => stats(all, p))

  // Console table
  outLog('Phase            n     ok%   p50   p95   p99   min   max')
  outLog('-'.repeat(60))
  for (const r of table) {
    outLog(
      `${r.phase.padEnd(16)} ${String(r.n).padStart(4)}  ${String(r.successPct).padStart(4)}%  ${String(r.p50).padStart(4)}  ${String(r.p95).padStart(4)}  ${String(r.p99).padStart(4)}  ${String(r.min).padStart(4)}  ${String(r.max).padStart(4)}`,
    )
  }
  for (const n of notRun) {
    outLog(`${n.phase.padEnd(16)} not run — ${n.reason}`)
  }
  outLog(`\nTotal time (excluding initial health probes): ${(wallMs / 1000).toFixed(2)}s\n`)

  const runAt = new Date().toISOString()
  const rows = table
    .map(
      (r) =>
        `| ${r.phase} | ${r.n} | ${r.successPct}% | ${r.p50} | ${r.p95} | ${r.p99} | ${r.min} | ${r.max} |`,
    )
    .join('\n')

  const callsPerPhase = `x402-paid=${paymentsPerSession}, mpp-charge-paid=${paymentsPerSession}, session-voucher=${paymentsPerSession}`
  const notRunLines = notRun.length
    ? notRun.map((n) => `- \`${n.phase}\` — ${n.reason}`).join('\n')
    : '_Every phase ran._'
  const healthLine = (h: HealthStatus) =>
    h.status === 0
      ? 'TransportError (unreachable)'
      : `HTTP ${h.status}${h.network ? ` (network: ${h.network})` : ''}`

  const md = `# KikisApp Stress Test (${network})

## Run

| | |
|---|---|
| runAt | ${runAt} |
| Mode | ${mode} |
| Agents | ${concurrentAgents} |
| Calls per phase | ${callsPerPhase} |
| Provider A | \`${providerAUrl}\` |
| Provider B | \`${providerBUrl}\` |
| Health A | ${healthLine(healthA)} |
| Health B | ${healthLine(healthB)} |
| Wall-clock | ${(wallMs / 1000).toFixed(2)}s (excludes initial health probes) |

> Note: \`Wall-clock\` (\`wallMs\`) measures only the timed stress phases (unpaid probes, paid calls, and streaming session); the initial \`/health\` metadata probes run before the timer starts and are excluded.

## Results (ms)

| Phase | n | ok% | p50 | p95 | p99 | min | max |
|---|---|---|---|---|---|---|---|
${rows}

## Not run

${notRunLines}

_Generated by \`agent/src/stress.ts\`_
`

  if (writeOutputs) {
    fs.mkdirSync(RESULTS_DIR, { recursive: true })
    fs.writeFileSync(path.join(DOCS_DIR, 'STRESS_TEST.md'), sanitizeSecrets(md))
    outLog('docs/STRESS_TEST.md written')

    const results = JSON.stringify(
      {
        runAt,
        wallMs,
        mode,
        network,
        agents: concurrentAgents,
        callsPerPhase,
        providers: { a: providerAUrl, b: providerBUrl },
        table,
        raw: all,
        notRun,
      },
      null,
      2,
    )
    fs.writeFileSync(
      path.join(RESULTS_DIR, 'latest.json'),
      sanitizeSecrets(results),
    )
    outLog('docs/stress-results/latest.json written\n')
  }

  const failed = all.filter((s) => !s.ok)
  if (failed.length > 0 && exitOnFailure) {
    errLog(`✘ ${failed.length} failed sample(s) across ${ranPhases.length} phase(s)`)
    process.exit(1)
  }

  return { network, discrepancies, samples: all, wallMs, report: md }
}

const isDirectRun =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  runStress().catch((e) => {
    logError(e)
    process.exit(1)
  })
}
