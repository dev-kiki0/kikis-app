/**
 * handlers.ts
 *
 * Pure, unit-testable handler functions for every MCP tool exposed by the
 * KikisApp MCP server.  All external I/O dependencies (KikisAppClient,
 * Supabase, Stellar Horizon, the in-process openSessions map) are injected via
 * the `HandlerDeps` parameter so tests can supply lightweight fakes without
 * touching the network.
 *
 * index.ts is responsible only for wiring: constructing real deps, building
 * the MCP Server, and dispatching to these functions.
 */

import {
  type KikisAppClient,
  type SessionHandle,
  type PaymentMode,
  amountToStroops,
  stroopsToAmount,
  fetchLedgerSequence,
} from '@kikis-app/kikis-app'
import { Keypair, Horizon } from '@stellar/stellar-sdk'
import { MAX_STREAM_MESSAGES } from './tools.js'

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

/** The shape every handler returns — compatible with MCP CallToolResult.
 * Must be a type alias (not interface) so TypeScript infers the implicit index
 * signature required by MCP SDK 1.29's ServerResult union. */
export type ToolResult = {
  content: Array<{ type: 'text'; text: string }>
  isError?: true
}

/** Database row representation for a provider in Supabase registry. */
export interface ProviderRow {
  name: string
  description: string
  network: string
  modes: string[]
  tags: string[]
  base_url: string
  manifest: { asset?: string } | null
  [key: string]: unknown
}

export interface SupabaseQueryResult {
  data: ProviderRow[] | null
  error: { message: string } | null
}

/** Chainable query builder type for Supabase provider queries. */
export interface SupabaseQueryBuilder {
  eq?: (field: string, value: unknown) => SupabaseQueryBuilder
  overlaps?: (field: string, values: string[]) => SupabaseQueryBuilder | Promise<SupabaseQueryResult>
  then?: (onfulfilled: (res: SupabaseQueryResult) => unknown) => unknown
  [key: string]: unknown
}

/** All external dependencies required by the handlers.  Inject fakes in tests. */
export interface HandlerDeps {
  /** Initialised KikisAppClient for paying / opening sessions. */
  client: KikisAppClient
  /** Live sessions keyed by channelId; shared across open/stream/close. */
  openSessions: Map<string, SessionHandle>
  /** Supabase client for list_providers, or null when not configured. */
  supabase: {
    from: (table: string) => {
      select: (cols: string) => SupabaseQueryBuilder
    }
  } | null
  /** Raw Stellar secret key — used by check_balance to derive the public key. */
  stellarSecret: string
  /** 'testnet' | 'mainnet' — controls which Horizon endpoint is queried. */
  stellarNetwork: 'testnet' | 'mainnet'
  /**
   * Optional: override the Horizon.Server constructor for testing.
   * When omitted the handler creates a real Horizon.Server from stellarNetwork.
   */
  createHorizonServer?: (url: string) => {
    loadAccount: (publicKey: string) => Promise<{ balances: HorizonBalance[] }>
  }
  /**
   * Optional: override the fetch used by open_session's min_deposit preflight.
   * When omitted the global fetch is used.
   */
  fetchManifest?: (url: string) => Promise<{
    ok?: boolean
    status?: number
    statusText?: string
    json: () => Promise<unknown>
  }>
  /**
   * Optional: override ledger sequence fetching for testing check_vault_status.
   */
  fetchLedgerSequence?: (
    network: 'testnet' | 'mainnet',
    options?: { sorobanRpcUrl?: string; rpcTimeoutMs?: number },
  ) => Promise<number>
}

// ---------------------------------------------------------------------------
// ok / err helpers
// ---------------------------------------------------------------------------

function ok(payload: unknown): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  }
}

function err(message: string): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ success: false, error: message }, null, 2) }],
    isError: true,
  }
}

/**
 * Validate that a URL string parses cleanly and has an http: or https: scheme.
 * Returns an error message string if invalid, or null if valid.
 */
export function validateHttpUrl(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'Invalid URL: must be an http or https URL'
    }
    return null
  } catch {
    return 'Invalid URL: must be an http or https URL'
  }
}

function formatAmount(units: bigint, decimals: number, minDecimals = 2): string {
  let str = stroopsToAmount(units, decimals)
  if (minDecimals > 0) {
    if (!str.includes('.')) {
      str += '.' + '0'.repeat(minDecimals)
    } else {
      const frac = str.split('.')[1]!
      if (frac.length < minDecimals) {
        str += '0'.repeat(minDecimals - frac.length)
      }
    }
  }
  return str
}

// ---------------------------------------------------------------------------
// pay_for_data
// ---------------------------------------------------------------------------

export interface PayForDataArgs {
  url: string
  max_amount: string
  preferred_mode?: PaymentMode
}

/**
 * Validate price against max_amount then execute the payment.
 *
 * preferred_mode maps to ModeSelectOptions.forceMode — the field is NOT called
 * preferredMode, so we must not pass it by that name (silent drop, issue #199).
 */
export async function handlePayForData(
  args: PayForDataArgs,
  deps: HandlerDeps,
): Promise<ToolResult> {
  const { url, max_amount, preferred_mode } = args
  const { client } = deps

  const urlErr = validateHttpUrl(url)
  if (urlErr) {
    return err(urlErr)
  }

  if (preferred_mode === 'mpp-session' || preferred_mode === 'mpp-session-ws') {
    return err(
      'Provider requires mpp-session mode. Please call open_session with this URL instead.',
    )
  }

  const modeOptions = preferred_mode
    ? { forceMode: preferred_mode as PaymentMode }
    : undefined

  let estimate
  try {
    estimate = await client.estimateCost(url, modeOptions)
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (msg.includes('openSession') || msg.includes('mpp-session')) {
      return err(
        'Provider requires mpp-session mode. Please call open_session with this URL instead.',
      )
    }
    throw error
  }

  if (estimate.mode === 'mpp-session' || estimate.mode === 'mpp-session-ws') {
    return err(
      'Provider requires mpp-session mode. Please call open_session with this URL instead.',
    )
  }

  if (estimate.amount === undefined || isNaN(parseFloat(estimate.amount))) {
    return err('Provider returned an undefined or invalid price')
  }

  const maxAmountParsed = parseFloat(max_amount)
  if (isNaN(maxAmountParsed) || maxAmountParsed < 0) {
    return err(
      `Invalid max_amount: must be a non-negative number (received "${max_amount}")`,
    )
  }

  if (parseFloat(estimate.amount) > maxAmountParsed) {
    return err(
      `Provider cost ${estimate.amount} ${estimate.asset} exceeds max_amount ${max_amount} USDC`,
    )
  }

  let result
  try {
    result = await client.pay(url, modeOptions)
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (msg.includes('openSession') || msg.includes('mpp-session')) {
      return err(
        'Provider requires mpp-session mode. Please call open_session with this URL instead.',
      )
    }
    throw error
  }

  return ok({
    success: true,
    mode: result.mode,
    amount: result.amount,
    tx_hash: result.txHash,
    timestamp: result.timestamp,
    data: result.data,
  })
}

// ---------------------------------------------------------------------------
// open_session
// ---------------------------------------------------------------------------

export interface OpenSessionArgs {
  url: string
  initial_deposit?: string
}

/**
 * Optionally run the min_deposit preflight, then open a session.
 */
export async function handleOpenSession(
  args: OpenSessionArgs,
  deps: HandlerDeps,
): Promise<ToolResult> {
  const { url, initial_deposit } = args
  const { client, openSessions } = deps

  const urlErr = validateHttpUrl(url)
  if (urlErr) {
    return err(urlErr)
  }

  if (initial_deposit !== undefined) {
    const parsed = parseFloat(initial_deposit)
    if (isNaN(parsed) || parsed < 0) {
      return err(
        `Invalid initial_deposit: must be a non-negative number (received "${initial_deposit}")`,
      )
    }
  }

  const fetchFn = deps.fetchManifest ?? fetch
  try {
    const res = await fetchFn(url)
    if (res.ok === false) {
      return err(
        `Failed to fetch provider manifest: ${res.status ?? 'unknown'} ${res.statusText ?? ''}`.trim(),
      )
    }
    const manifest = (await res.json()) as { min_deposit?: string | number }
    if (manifest.min_deposit !== undefined) {
      const minDeposit = parseFloat(String(manifest.min_deposit))
      if (!isNaN(minDeposit) && minDeposit > 0) {
        const deposit = initial_deposit !== undefined ? parseFloat(initial_deposit) : 0
        if (deposit < minDeposit) {
          return err(
            `initial_deposit ${deposit} is below provider min_deposit ${minDeposit}`,
          )
        }
      }
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return err(`Failed to fetch provider manifest: ${msg}`)
  }

  const session = await client.openSession(url, {
    initialDeposit: initial_deposit,
  })
  openSessions.set(session.channelId, session)

  return ok({
    success: true,
    channel_id: session.channelId,
    url,
    initial_deposit: initial_deposit ?? '0',
  })
}

// ---------------------------------------------------------------------------
// stream_session
// ---------------------------------------------------------------------------

export interface StreamSessionArgs {
  channel_id: string
  max_messages?: number
}

export async function handleStreamSession(
  args: StreamSessionArgs,
  deps: HandlerDeps,
): Promise<ToolResult> {
  const { channel_id, max_messages } = args
  const { openSessions } = deps

  const session = openSessions.get(channel_id)
  if (!session) {
    return err(`No open session found for channel_id "${channel_id}"`)
  }

  const limit = max_messages ?? MAX_STREAM_MESSAGES
  const messages: unknown[] = []
  for await (const message of session.stream()) {
    messages.push(message)
    if (messages.length >= limit) break
  }

  return ok({
    success: true,
    channel_id,
    messages,
  })
}

// ---------------------------------------------------------------------------
// close_session
// ---------------------------------------------------------------------------

export interface CloseSessionArgs {
  channel_id: string
}

export async function handleCloseSession(
  args: CloseSessionArgs,
  deps: HandlerDeps,
): Promise<ToolResult> {
  const { channel_id } = args
  const { openSessions } = deps

  const session = openSessions.get(channel_id)
  if (!session) {
    return err(`No open session found for channel_id "${channel_id}"`)
  }

  await session.close()
  openSessions.delete(channel_id)

  return ok({
    success: true,
    channel_id,
    closed: true,
  })
}

// ---------------------------------------------------------------------------
// list_providers
// ---------------------------------------------------------------------------

export interface ListProvidersArgs {
  network?: string
  mode?: string
  tag?: string
}

export async function handleListProviders(
  args: ListProvidersArgs,
  deps: HandlerDeps,
): Promise<ToolResult> {
  const { supabase } = deps
  if (!supabase) {
    return err('Supabase is not configured; cannot list providers')
  }

  let query = supabase.from('providers').select('*')
  if (args.network) {
    query = query.eq ? query.eq('network', args.network) : query
  }
  if (args.mode) {
    query = query.eq ? query.eq('modes', args.mode) : query
  }
  if (args.tag) {
    query = query.eq ? query.eq('tags', args.tag) : query
  }

  const result = (await query) as SupabaseQueryResult
  if (result.error) {
    return err(`Failed to list providers: ${result.error.message}`)
  }

  return ok({
    success: true,
    providers: result.data ?? [],
  })
}

// ---------------------------------------------------------------------------
// check_balance
// ---------------------------------------------------------------------------

export interface HorizonBalance {
  asset_type: string
  asset_code?: string
  balance: string
}

export async function handleCheckBalance(deps: HandlerDeps): Promise<ToolResult> {
  const { stellarSecret, stellarNetwork } = deps

  let publicKey: string
  try {
    publicKey = Keypair.fromSecret(stellarSecret).publicKey()
  } catch {
    return err('Invalid stellar secret key')
  }

  const horizonUrl =
    stellarNetwork === 'mainnet'
      ? 'https://horizon.stellar.org'
      : 'https://horizon-testnet.stellar.org'

  const server = deps.createHorizonServer
    ? deps.createHorizonServer(horizonUrl)
    : new Horizon.Server(horizonUrl)

  try {
    const account = await server.loadAccount(publicKey)
    return ok({
      success: true,
      public_key: publicKey,
      network: stellarNetwork,
      balances: account.balances,
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return err(`Failed to load account balances: ${msg}`)
  }
}

// ---------------------------------------------------------------------------
// check_vault_status
// ---------------------------------------------------------------------------

export interface CheckVaultStatusArgs {
  soroban_rpc_url?: string
  rpc_timeout_ms?: number
}

export async function handleCheckVaultStatus(
  args: CheckVaultStatusArgs,
  deps: HandlerDeps,
): Promise<ToolResult> {
  const { stellarNetwork } = deps
  const fetchLedger = deps.fetchLedgerSequence ?? fetchLedgerSequence

  let currentLedger: number | null = null
  let ledgerStatus: 'ok' | 'unavailable' = 'ok'
  let ledgerError: string | undefined

  try {
    currentLedger = await fetchLedger(stellarNetwork, {
      sorobanRpcUrl: args.soroban_rpc_url,
      rpcTimeoutMs: args.rpc_timeout_ms,
    })
  } catch (error) {
    ledgerStatus = 'unavailable'
    ledgerError = error instanceof Error ? error.message : String(error)
  }

  return ok({
    success: true,
    network: stellarNetwork,
    current_ledger_sequence: currentLedger,
    ledger_status: ledgerStatus,
    ...(ledgerError !== undefined ? { ledger_error: ledgerError } : {}),
  })
}
