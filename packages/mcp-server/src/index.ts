import { config as loadDotenv } from 'dotenv'
import path from 'path'
import os from 'os'
import { fileURLToPath } from 'url'
import { readFileSync } from 'fs'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { KikisAppClient, FileSpendStore } from '@kikis-app/kikis-app'
import type { SessionHandle } from '@kikis-app/kikis-app'
import { createClient } from '@supabase/supabase-js'
import { TOOLS } from './tools.js'
import {
  handlePayForData,
  handleOpenSession,
  handleStreamSession,
  handleCloseSession,
  handleCheckBalance,
  handleListProviders,
  handleCheckSpendCap,
  handleCheckVaultStatus,
  type HandlerDeps,
  type PayForDataArgs,
  type OpenSessionArgs,
  type StreamSessionArgs,
  type CloseSessionArgs,
  type CheckBalanceArgs,
  type ListProvidersArgs,
} from './handlers.js'

// Load package.json version for MCP server identification
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const packageJson = JSON.parse(
  readFileSync(path.join(__dirname, '../package.json'), 'utf-8'),
) as { version: string }
const VERSION = packageJson.version

// Load environment variables (supports .env files for external secret management)
const envPath = process.env.KIKIS_APP_ENV_FILE
if (envPath) {
  // An explicitly configured env file must load successfully. If it fails we
  // report a distinct, actionable startup error (without printing any values)
  // so operators don't silently fall back to inherited environment values.
  const result = loadDotenv({ path: envPath })
  if (result.error) {
    const reason = result.error instanceof Error ? result.error.message : String(result.error)
    console.error(
      `Error: Failed to load environment file from KIKIS_APP_ENV_FILE (${envPath}): ${reason}`
    )
    console.error(
      'Check that the path exists, is readable, and contains valid KEY=VALUE entries, or unset KIKIS_APP_ENV_FILE to use the default optional .env behavior.'
    )
    process.exit(1)
  }
} else {
  // Default .env is optional; a missing file is not an error.
  loadDotenv()
}

// Environment variables
const STELLAR_SECRET = process.env.STELLAR_SECRET || process.env.KIKIS_APP_WALLET_SECRET

// Validate STELLAR_NETWORK before it reaches the client or Horizon lookups.
// Unset preserves the documented testnet default; unknown values fail fast
// with an actionable startup error naming the variable.
const SUPPORTED_STELLAR_NETWORKS = ['testnet', 'mainnet'] as const
type StellarNetwork = (typeof SUPPORTED_STELLAR_NETWORKS)[number]

function resolveStellarNetwork(raw: string | undefined): StellarNetwork {
  const value = raw === undefined || raw === '' ? 'testnet' : raw
  if (!(SUPPORTED_STELLAR_NETWORKS as readonly string[]).includes(value)) {
    console.error(
      `Error: STELLAR_NETWORK must be one of ${SUPPORTED_STELLAR_NETWORKS.join(', ')} (got "${value}")`
    )
    process.exit(1)
  }
  return value as StellarNetwork
}

const STELLAR_NETWORK: StellarNetwork = resolveStellarNetwork(process.env.STELLAR_NETWORK)
const COMMITMENT_SECRET = process.env.COMMITMENT_SECRET
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_KEY = process.env.SUPABASE_KEY || process.env.SUPABASE_SERVICE_KEY

// Per-tool execution timeout (default 30s). Overridable via env for operators.
// KIKIS_APP_TOOL_TIMEOUT_MS is expressed in milliseconds; non-numeric or
// non-positive values fall back to the 30_000ms default.
// Node timers only support delays up to the signed 32-bit integer limit; any
// larger value overflows and fires immediately, so reject it at startup.
const DEFAULT_TOOL_TIMEOUT_MS = 30_000
const MAX_TOOL_TIMEOUT_MS = 2_147_483_647

function resolveToolTimeout(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_TOOL_TIMEOUT_MS
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > MAX_TOOL_TIMEOUT_MS) {
    console.error(
      `Error: KIKIS_APP_TOOL_TIMEOUT_MS must be a positive integer between 1 and ${MAX_TOOL_TIMEOUT_MS} (got "${raw}")`
    )
    process.exit(1)
  }
  return parsed
}

const TOOL_TIMEOUT_MS = resolveToolTimeout(process.env.KIKIS_APP_TOOL_TIMEOUT_MS)

if (process.env.SUPABASE_SERVICE_KEY) {
  console.warn('WARNING: Using SUPABASE_SERVICE_KEY bypasses RLS. Use an anon key for list_providers (anon + public_read_providers RLS is sufficient).')
}

if (!STELLAR_SECRET) {
  console.error('Error: STELLAR_SECRET or KIKIS_APP_WALLET_SECRET environment variable is required')
  process.exit(1)
}

const KIKIS_APP_DAILY_CAP = process.env.KIKIS_APP_DAILY_CAP
if (!KIKIS_APP_DAILY_CAP) {
  console.error('Error: KIKIS_APP_DAILY_CAP environment variable is required to prevent unbounded spending')
  process.exit(1)
}

// Spend store path.
//
// The default path is derived only from the home directory, so every MCP
// process running under the same user — regardless of wallet or network —
// resolves to the same file:
//
//   testnet wallet A -> ~/.kikis-app/spend.json
//   mainnet wallet B -> ~/.kikis-app/spend.json
//
// Those processes therefore share one daily spend accumulator. If you want
// independent accumulators per environment, set KIKIS_APP_SPEND_STORE_PATH
// explicitly for each one, e.g.:
//
//   KIKIS_APP_SPEND_STORE_PATH=~/.kikis-app/spend-testnet.json
//   KIKIS_APP_SPEND_STORE_PATH=~/.kikis-app/spend-mainnet.json
const spendStorePath = process.env.KIKIS_APP_SPEND_STORE_PATH || path.join(os.homedir(), '.kikis-app', 'spend.json')

// Initialize KikisApp client
const client = new KikisAppClient({
  wallet: STELLAR_SECRET,
  network: STELLAR_NETWORK,
  commitmentSecret: COMMITMENT_SECRET,
  spendCap: { daily: KIKIS_APP_DAILY_CAP, asset: 'USDC' },
  spendStore: new FileSpendStore(spendStorePath),
})

// Initialize Supabase client for provider registry
let supabase: ReturnType<typeof createClient> | null = null
if (SUPABASE_URL && SUPABASE_KEY) {
  supabase = createClient(SUPABASE_URL, SUPABASE_KEY)
}

// Sessions opened via open_session, keyed by channelId, so a later
// close_session/stream_session call in the same server process can find the
// live handle again. If the process restarts, in-flight sessions are not
// recoverable here — the SDK's own maxDurationMs guard still auto-closes the
// underlying channel on-chain so collateral is never stranded indefinitely.
const openSessions = new Map<string, SessionHandle>()

// Shared dependency bundle passed into every handler
const deps: HandlerDeps = {
  client,
  openSessions,
  supabase: supabase as HandlerDeps['supabase'],
  stellarSecret: STELLAR_SECRET,
  stellarNetwork: STELLAR_NETWORK,
}

// Tool definitions live in tools.ts so they can be imported and tested
// independently without triggering index.ts side-effects.

// Create MCP server
const server = new Server(
  {
    name: '@kikis-app/mcp-server',
    version: VERSION,
  },
  {
    capabilities: {
      tools: {},
    },
  }
)

// List tools handler
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools: TOOLS }
})

// In-flight tool executions keyed by MCP request id, so a cancellation
// notification can abort the matching AbortController.
const inFlightTools = new Map<string | number, AbortController>()

// Listen for MCP protocol cancellation notifications and abort the matching
// in-flight tool execution.
server.setNotificationHandler(
  { method: 'notifications/cancelled' } as never,
  async (notification: { params?: { requestId?: string | number } }) => {
    const requestId = notification?.params?.requestId
    if (requestId === undefined) return
    const controller = inFlightTools.get(requestId)
    if (controller) {
      controller.abort(new Error('Tool execution cancelled by MCP client'))
    }
  }
)

// Call tool handler — delegates to pure handler functions in handlers.ts
server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
  const { name, arguments: args } = request.params
  const requestId = extra?.requestId as string | number | undefined

  const controller = new AbortController()
  if (requestId !== undefined) {
    inFlightTools.set(requestId, controller)
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      const err = new Error(
        `Tool "${name}" timed out after ${TOOL_TIMEOUT_MS}ms`
      )
      controller.abort(err)
      reject(err)
    }, TOOL_TIMEOUT_MS)
  })

  try {
    let result: unknown

    switch (name) {
      case 'pay_for_data':
        result = await Promise.race([
          handlePayForData(deps, args as unknown as PayForDataArgs, controller.signal),
          timeoutPromise,
        ])
        break
      case 'open_session':
        result = await Promise.race([
          handleOpenSession(deps, args as unknown as OpenSessionArgs, controller.signal),
          timeoutPromise,
        ])
        break
      case 'stream_session':
        result = await Promise.race([
          handleStreamSession(deps, args as unknown as StreamSessionArgs, controller.signal),
          timeoutPromise,
        ])
        break
      case 'close_session':
        result = await Promise.race([
          handleCloseSession(deps, args as unknown as CloseSessionArgs, controller.signal),
          timeoutPromise,
        ])
        break
      case 'check_balance':
        result = await Promise.race([
          handleCheckBalance(deps, args as unknown as CheckBalanceArgs, controller.signal),
          timeoutPromise,
        ])
        break
      case 'list_providers':
        result = await Promise.race([
          handleListProviders(deps, args as unknown as ListProvidersArgs, controller.signal),
          timeoutPromise,
        ])
        break
      case 'check_spend_cap':
        result = await Promise.race([
          handleCheckSpendCap(deps, controller.signal),
          timeoutPromise,
        ])
        break
      case 'check_vault_status':
        result = await Promise.race([
          handleCheckVaultStatus(deps, controller.signal),
          timeoutPromise,
        ])
        break
      default:
        return {
          content: [{ type: 'text', text: `Unknown tool: ${name}` }],
          isError: true,
        }
    }

    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      content: [{ type: 'text', text: `Error: ${message}` }],
      isError: true,
    }
  } finally {
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle)
    if (requestId !== undefined) inFlightTools.delete(requestId)
  }
})

// Start server
async function main() {
  const transport = new StdioServerTransport()
  await server.connect(transport)
  console.error(`@kikis-app/mcp-server v${VERSION} running on stdio`)
}

main().catch((error) => {
  console.error('Fatal error:', error)
  process.exit(1)
})
