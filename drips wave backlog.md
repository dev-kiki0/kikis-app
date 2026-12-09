# RouteDock / KikisApp — Engineering Issue Backlog

**Active drafts: 0**

86 original records moved to the [archive](drips-wave-archived-issues.md).

See the [duplicate audit](drips-backlog-duplicate-audit.md) for classifications, current code evidence, and removal mappings. The [pre-cleanup backup](drips%20wave%20backlog.pre-dedup.backup.md) preserves the complete original publication registers and all draft bodies.

See the [publication readiness report](drips-backlog-publication-readiness.md) for final classifications. The [pre-readiness backup](drips%20wave%20backlog.pre-readiness.backup.md) preserves the 146-entry snapshot.

## Project overview

RouteDock (maintained locally within this repository as `kikis-app`) is a unified, autonomous payment execution and settlement layer for AI agents operating on the Stellar network and Soroban smart contract platform. Autonomous agents require sub-cent, low-latency, and policy-governed transaction rails to discover API services, negotiate payment requirements, execute discrete or continuous payments, and settle transactions without manual human intervention.

RouteDock unifies four distinct payment execution modes under a single client abstraction:
1. **x402**: HTTP 402 Payment Required flows with signed payment headers settled via payment facilitators (such as OpenZeppelin Channels).
2. **mpp-charge**: Discrete, single-request pull payments leveraging the Metered Payment Protocol (MPP) and Stellar Asset Contracts (SAC).
3. **mpp-session**: Streaming, continuous payment sessions built on Soroban state channels (`stellar-experimental/one-way-channel`), issuing monotonic cumulative vouchers over Server-Sent Events (SSE).
4. **mpp-session-ws**: High-performance WebSocket variant of MPP sessions, opening channels and negotiating vouchers over HTTP before upgrading to persistent WebSockets for bidirectional and streaming AI workloads.

In addition to routing, the architecture integrates:
- **Soroban Agent Vault Contract (`contracts/agent-vault`)**: On-chain smart account enforcing daily USDC spend caps, payee allowlists with per-payee sub-caps, session-key ledger expiration, lifetime spend caps, and timelocked Wasm upgrades.
- **Nulth Zero-Knowledge Vault (`@kikis-app/nulth-sdk`)**: Off-chain ZK proof generation and verification for privacy-preserving agent spend authorization.
- **Model Context Protocol (MCP) Server (`@kikis-app/mcp-server`)**: Standardized tool interface allowing LLMs and autonomous agents (e.g., Claude Desktop, autonomous runners) to discover providers, check wallet balances, execute payments, and manage streaming sessions.
- **Edge Provider Infrastructure (`apps/provider-a`, `apps/provider-b`)**: Cloudflare Workers and Durable Object implementations for provider data feeds, settlement deduplication, and automated abandoned-session reconciliation.
- **Next.js Operator Dashboard (`apps/web`)**: Web UI for monitoring provider registries, real-time transaction activity, open session collateral, and settlement dispute status.

---

## New Local Issue Drafts

No active drafts.

## Publication Register

The register contains 121 publications verified against the GitHub API and 3 confirmed duplicate references. The latest review used 356 open and closed issues and default-branch source at `e7cacc49ea4f98d70953100a956b2df5b64e45d3`. The historical archive, backups, and earlier publication log were unavailable.

| Local ID | Issue Title | GitHub Issue | Labels | Status |
|---|---|---|---|---|
| 170 | [Dashboard] Send dashboard operators to the selected network explorer | [#345](https://github.com/dev-kiki0/kikis-app/issues/345) | `bug` | Published |
| 171 | [Dashboard] Avoid adding duplicate history entries for the active dashboard network | [#346](https://github.com/dev-kiki0/kikis-app/issues/346) | `enhancement` | Published |
| 172 | [Dashboard] Describe the row window behind voucher accumulation | [#347](https://github.com/dev-kiki0/kikis-app/issues/347) | `documentation` | Published |
| 173 | [Dashboard] Expose voucher chart values in an accessible summary | [#348](https://github.com/dev-kiki0/kikis-app/issues/348) | `accessibility` | Published |
| 175 | [Dashboard] Surface failed dashboard metric refreshes | [#349](https://github.com/dev-kiki0/kikis-app/issues/349) | `reliability` | Published |
| 176 | [Dashboard] Link the most recent settlement metric to its transaction | [#350](https://github.com/dev-kiki0/kikis-app/issues/350) | `enhancement` | Published |
| 177 | [Dashboard] Keep large dashboard aggregate totals displayable | [#351](https://github.com/dev-kiki0/kikis-app/issues/351) | `bug` | Published |
| 178 | [Dashboard] Specify which portion of a colon-delimited address is copied | [#352](https://github.com/dev-kiki0/kikis-app/issues/352) | `documentation` | Published |
| 182 | [Dashboard] Format session cumulative amounts from their decimal strings | [#353](https://github.com/dev-kiki0/kikis-app/issues/353) | `bug` | Published |
| 183 | [Dashboard] Make the wide session table scrollable from the keyboard | [#354](https://github.com/dev-kiki0/kikis-app/issues/354) | `accessibility` | Published |
| 184 | [Web] Encode explorer identifiers as single path segments | [#355](https://github.com/dev-kiki0/kikis-app/issues/355) | `reliability` | Published |
| 186 | [Web] Treat whitespace-only Supabase settings as missing | [#356](https://github.com/dev-kiki0/kikis-app/issues/356) | `bug` | Published |
| 187 | [Agent] Validate the manual recovery network before creating clients | [#357](https://github.com/dev-kiki0/kikis-app/issues/357) | `bug`, `developer-experience` | Published |
| 188 | [Agent] Validate complete Stellar secret keys for manual recovery | [#358](https://github.com/dev-kiki0/kikis-app/issues/358) | `bug`, `developer-experience` | Published |
| 189 | [Agent] Document the manual recovery command and its result counters | [#359](https://github.com/dev-kiki0/kikis-app/issues/359) | `documentation`, `developer-experience` | Published |
| 190 | [CI] Bound each E2E readiness HTTP request | [#360](https://github.com/dev-kiki0/kikis-app/issues/360) | `reliability`, `github_actions` | Published |
| 191 | [CI] Check the provider manifest against the SDK before live payments | [#361](https://github.com/dev-kiki0/kikis-app/issues/361) | `testing`, `github_actions` | Published |
| 193 | [CI] Report when provider health probes rely on a fallback host | [#362](https://github.com/dev-kiki0/kikis-app/issues/362) | `reliability`, `github_actions` | Published |
| 194 | [CI] Reject non-object provider manifests in watchdog probes | [#363](https://github.com/dev-kiki0/kikis-app/issues/363) | `testing`, `github_actions` | Published |
| 195 | [CI] Require an HTTP success status on the watchdog health endpoint | [#364](https://github.com/dev-kiki0/kikis-app/issues/364) | `reliability`, `github_actions` | Published |
| 196 | [CI] Clean up the provider probe report on shell exit | [#365](https://github.com/dev-kiki0/kikis-app/issues/365) | `refactor`, `github_actions` | Published |
| 197 | [CI] Give a failed release history lookup an explicit diagnostic | [#366](https://github.com/dev-kiki0/kikis-app/issues/366) | `reliability`, `github_actions` | Published |
| 198 | [CI] Verify the packed SDK includes a license file | [#367](https://github.com/dev-kiki0/kikis-app/issues/367) | `testing`, `github_actions` | Published |
| 199 | [CI] Run a local package-resolution check for published declarations | [#368](https://github.com/dev-kiki0/kikis-app/issues/368) | `testing`, `github_actions` | Published |
| 200 | [CI] Explain the difference between minimum supported Node and the CI version | [#369](https://github.com/dev-kiki0/kikis-app/issues/369) | `documentation`, `github_actions` | Published |
| 204 | [Database] Explain registry URL uniqueness across networks | [#370](https://github.com/dev-kiki0/kikis-app/issues/370) | `documentation`, `database` | Published |
| 205 | [MCP] Explain how MCP processes share the default spend file | [#371](https://github.com/dev-kiki0/kikis-app/issues/371) | `documentation`, `mcp` | Published |
| 206 | [MCP] Validate the MCP timer override within Node timer bounds | [#372](https://github.com/dev-kiki0/kikis-app/issues/372) | `bug`, `mcp` | Published |
| 208 | [MCP] Retain paid stream items when iterator cleanup fails | [#373](https://github.com/dev-kiki0/kikis-app/issues/373) | `reliability`, `mcp` | Published |
| 209 | [MCP] Retire auto-closed handles from the MCP session index | [#374](https://github.com/dev-kiki0/kikis-app/issues/374) | `reliability`, `mcp` | Published |
| 211 | [MCP] Distinguish an unavailable vault ledger from a successful status read | [#375](https://github.com/dev-kiki0/kikis-app/issues/375) | `reliability`, `mcp` | Published |
| 215 | [React] Reset previous session counters when opening a fresh session | [#376](https://github.com/dev-kiki0/kikis-app/issues/376) | `bug`, `sdk` | Published |
| 217 | [React] Allow the WebSocket payment mode in transaction hook filters | [#377](https://github.com/dev-kiki0/kikis-app/issues/377) | `bug`, `sdk` | Published |
| 218 | [React] Validate transaction hook row limits consistently | [#378](https://github.com/dev-kiki0/kikis-app/issues/378) | `bug`, `sdk` | Published |
| 223 | [Registry] Show how custom Horizon endpoints set the registry network | [#379](https://github.com/dev-kiki0/kikis-app/issues/379) | `documentation`, `sdk` | Published |
| 225 | [SDK Testing] Validate custom mock failure status at configuration time | [#380](https://github.com/dev-kiki0/kikis-app/issues/380) | `testing`, `sdk` | Published |
| 226 | [SDK Testing] Reject mock voucher rates beyond Stellar decimal precision | [#381](https://github.com/dev-kiki0/kikis-app/issues/381) | `testing`, `sdk` | Published |
| 228 | [SDK] Describe structured field handling in the console logger | [#382](https://github.com/dev-kiki0/kikis-app/issues/382) | `documentation`, `sdk` | Published |
| 229 | [SDK] Specify the retry behavior for nonpositive attempt limits | [#383](https://github.com/dev-kiki0/kikis-app/issues/383) | `testing`, `sdk` | Published |
| 233 | [SDK] Explain why manifest asset order controls default selection | [#384](https://github.com/dev-kiki0/kikis-app/issues/384) | `documentation`, `sdk` | Published |
| 235 | [SDK Store] Clarify how a custom spend updater cancels a write | [#385](https://github.com/dev-kiki0/kikis-app/issues/385) | `documentation`, `sdk` | Published |
| 238 | [SDK Store] Retain the original updater error when lock release also fails | [#386](https://github.com/dev-kiki0/kikis-app/issues/386) | `errors`, `sdk` | Published |
| 240 | [Provider] Keep settlement cache eviction constant time at capacity | [#387](https://github.com/dev-kiki0/kikis-app/issues/387) | `performance`, `provider` | Published |
| 241 | [Provider] Define whether settlement cache records are mutable snapshots | [#388](https://github.com/dev-kiki0/kikis-app/issues/388) | `testing`, `provider` | Published |
| 242 | [SDK Store] Exercise the settlement store response with an invalid timestamp | [#389](https://github.com/dev-kiki0/kikis-app/issues/389) | `testing`, `sdk` | Published |
| 244 | [Workers] Explain Provider A's process-local settlement cache fallback | [#390](https://github.com/dev-kiki0/kikis-app/issues/390) | `documentation`, `provider` | Published |
| 245 | [Workers] Join Provider A's public base URL and price path consistently | [#391](https://github.com/dev-kiki0/kikis-app/issues/391) | `bug`, `provider` | Published |
| 246 | [Workers] Validate Horizon orderbook payloads before caching them | [#392](https://github.com/dev-kiki0/kikis-app/issues/392) | `reliability`, `provider` | Published |
| 248 | [Workers] Describe what the Provider B health registry field checks | [#393](https://github.com/dev-kiki0/kikis-app/issues/393) | `documentation`, `provider` | Published |
| 249 | [Workers] Include Durable Object RPC failures in scheduled recovery diagnostics | [#394](https://github.com/dev-kiki0/kikis-app/issues/394) | `reliability`, `provider` | Published |
| 250 | [Workers] Verify a failed registry write leaves the registration window open | [#395](https://github.com/dev-kiki0/kikis-app/issues/395) | `testing`, `provider` | Published |
| 253 | [Workers] Verify session callbacks remain callable without a registry | [#396](https://github.com/dev-kiki0/kikis-app/issues/396) | `testing`, `provider` | Published |
| 256 | [Agent] Reject unsupported networks in the reference agent runner | [#397](https://github.com/dev-kiki0/kikis-app/issues/397) | `bug`, `developer-experience` | Published |
| 257 | [Agent] Bound the optional balance diagnostic on reference agent startup | [#398](https://github.com/dev-kiki0/kikis-app/issues/398) | `reliability`, `developer-experience` | Published |
| 258 | [Agent] Require stress payment samples to match the requested mode | [#399](https://github.com/dev-kiki0/kikis-app/issues/399) | `testing`, `developer-experience` | Published |
| 259 | [Agent] Clarify which phases are included in stress wall time | [#400](https://github.com/dev-kiki0/kikis-app/issues/400) | `documentation`, `developer-experience` | Published |
| 260 | [Agent] Show unavailable latency for stress phases with no successful samples | [#401](https://github.com/dev-kiki0/kikis-app/issues/401) | `bug`, `developer-experience` | Published |
| 261 | [Agent] Explain that stress concurrency applies to unpaid probes | [#402](https://github.com/dev-kiki0/kikis-app/issues/402) | `documentation`, `developer-experience` | Published |
| 263 | [Agent] Distinguish a failed stress transport request from an HTTP response | [#403](https://github.com/dev-kiki0/kikis-app/issues/403) | `errors`, `developer-experience` | Published |
| 264 | [Examples] Wait for mock specialist readiness before the first request | [#404](https://github.com/dev-kiki0/kikis-app/issues/404) | `reliability`, `developer-experience` | Published |
| 265 | [Examples] Sum specialist example payments in exact decimal units | [#405](https://github.com/dev-kiki0/kikis-app/issues/405) | `bug`, `developer-experience` | Published |
| 266 | [Examples] Normalize the configured specialist base URL before adding the route | [#406](https://github.com/dev-kiki0/kikis-app/issues/406) | `bug`, `developer-experience` | Published |
| 267 | [Examples] Require the local asset contract only when starting the inference mock | [#407](https://github.com/dev-kiki0/kikis-app/issues/407) | `bug`, `developer-experience` | Published |
| 268 | [Examples] Describe the mock inference payee's lifetime | [#408](https://github.com/dev-kiki0/kikis-app/issues/408) | `documentation`, `developer-experience` | Published |
| 269 | [Examples] Close the mock inference listener after a failed inference request | [#409](https://github.com/dev-kiki0/kikis-app/issues/409) | `reliability`, `developer-experience` | Published |
| 270 | [Examples] Distinguish missing feed timestamps from local observation time | [#410](https://github.com/dev-kiki0/kikis-app/issues/410) | `documentation`, `developer-experience` | Published |
| 271 | [Examples] Report usable orderbook updates separately from paid stream items | [#411](https://github.com/dev-kiki0/kikis-app/issues/411) | `enhancement`, `developer-experience` | Published |
| 272 | [Examples] Define how the orderbook example handles crossed quotes | [#412](https://github.com/dev-kiki0/kikis-app/issues/412) | `testing`, `developer-experience` | Published |
| 273 | [Web] Resolve the hero snippet output relative to its generator | [#413](https://github.com/dev-kiki0/kikis-app/issues/413) | `developer-experience` | Published |
| 274 | [Web] Show the discrete return modes in the landing payment snippet | [#414](https://github.com/dev-kiki0/kikis-app/issues/414) | `documentation` | Published |
| 276 | [Database] Use one stated retention period in the settlement migration comments | [#415](https://github.com/dev-kiki0/kikis-app/issues/415) | `documentation`, `database` | Published |
| 277 | [Database] Assert public session reads expose only the reviewed columns | [#416](https://github.com/dev-kiki0/kikis-app/issues/416) | `testing`, `database` | Published |
| 278 | [Database] Align the registry insert description with its deployed RLS policies | [#417](https://github.com/dev-kiki0/kikis-app/issues/417) | `documentation`, `database` | Published |
| 280 | [SDK] Cover uppercase and prefixed Wasm hash pins | [#418](https://github.com/dev-kiki0/kikis-app/issues/418) | `testing`, `sdk` | Published |
| 281 | [SDK] Cover a missing instance in vault Wasm verification | [#419](https://github.com/dev-kiki0/kikis-app/issues/419) | `testing`, `sdk` | Published |
| 282 | [SDK] Exercise the vault verification deadline against pending RPC work | [#420](https://github.com/dev-kiki0/kikis-app/issues/420) | `testing`, `sdk` | Published |
| 283 | [SDK] Skip request body serialization for methods that discard it | [#421](https://github.com/dev-kiki0/kikis-app/issues/421) | `bug`, `sdk` | Published |
| 284 | [SDK] Give HTTP request body serialization failures a useful error | [#422](https://github.com/dev-kiki0/kikis-app/issues/422) | `errors`, `sdk` | Published |
| 289 | [SDK] Pin manifest array order in canonical digests | [#423](https://github.com/dev-kiki0/kikis-app/issues/423) | `testing`, `sdk` | Published |
| 291 | [Nulth] Specify the pricing assumptions of paymentContextFromManifest | [#424](https://github.com/dev-kiki0/kikis-app/issues/424) | `documentation`, `sdk` | Published |
| 292 | [Nulth] Use a typed configuration error for missing signer mode pricing | [#425](https://github.com/dev-kiki0/kikis-app/issues/425) | `errors`, `sdk` | Published |
| 293 | [Nulth] Validate policy initialization at ledger bucket boundaries | [#426](https://github.com/dev-kiki0/kikis-app/issues/426) | `testing`, `sdk` | Published |
| 294 | [Nulth] Cover multibyte byte lengths in canonical Nulth string encoding | [#427](https://github.com/dev-kiki0/kikis-app/issues/427) | `testing`, `sdk` | Published |
| 295 | [Contracts] Explain spend counter continuity when rotating the authorized token | [#428](https://github.com/dev-kiki0/kikis-app/issues/428) | `documentation`, `smart-contracts` | Published |
| 297 | [Contracts] Pin the vault event behavior for repeated freeze requests | [#429](https://github.com/dev-kiki0/kikis-app/issues/429) | `testing`, `smart-contracts` | Published |
| 298 | [Contracts] Describe vault view behavior for an uninitialized contract | [#430](https://github.com/dev-kiki0/kikis-app/issues/430) | `documentation`, `smart-contracts` | Published |
| 299 | [Contracts] Distinguish the vault's ledger-day bucket from the agent's UTC daily cap | [#431](https://github.com/dev-kiki0/kikis-app/issues/431) | `documentation`, `smart-contracts` | Published |
| 185 | [Web] Distinguish future timestamps from events that just occurred | [#432](https://github.com/dev-kiki0/kikis-app/issues/432) | `enhancement` | Published |
| 192 | [CI] Capture local provider logs when payment assertions fail | [#433](https://github.com/dev-kiki0/kikis-app/issues/433) | `reliability`, `github_actions` | Published |
| 201 | [Database] Verify that session voucher counts remain nonnegative | [#434](https://github.com/dev-kiki0/kikis-app/issues/434) | `testing`, `database` | Published |
| 203 | [Database] Make the most recent settlement selection deterministic on equal timestamps | [#435](https://github.com/dev-kiki0/kikis-app/issues/435) | `reliability`, `database` | Published |
| 207 | [MCP] Report a failed deposit preflight HTTP response directly | [#436](https://github.com/dev-kiki0/kikis-app/issues/436) | `errors`, `mcp` | Published |
| 210 | [MCP] Include the spend cap asset in the tool response | [#437](https://github.com/dev-kiki0/kikis-app/issues/437) | `enhancement`, `mcp` | Published |
| 219 | [React] Verify independent transaction subscriptions for identical channel filters | [#438](https://github.com/dev-kiki0/kikis-app/issues/438) | `testing`, `sdk` | Published |
| 224 | [Registry] Pin how the SDK chooses records when the Supabase registry exceeds its limit | [#439](https://github.com/dev-kiki0/kikis-app/issues/439) | `testing`, `sdk` | Published |
| 227 | [SDK Testing] Keep synthetic voucher amounts exact at large cumulative totals | [#440](https://github.com/dev-kiki0/kikis-app/issues/440) | `testing`, `sdk` | Published |
| 230 | [SDK] Verify circuit breaker failure-window boundaries with an injected clock | [#441](https://github.com/dev-kiki0/kikis-app/issues/441) | `testing`, `sdk` | Published |
| 243 | [Workers] Throttle repeated manifest registration in Provider A | [#442](https://github.com/dev-kiki0/kikis-app/issues/442) | `performance`, `provider` | Published |
| 247 | [Workers] Check that Provider A's concurrent orderbook reads stay scoped by requested depth | [#443](https://github.com/dev-kiki0/kikis-app/issues/443) | `testing`, `provider` | Published |
| 262 | [Agent] Report provider network discrepancies before the stress harness pays | [#444](https://github.com/dev-kiki0/kikis-app/issues/444) | `reliability`, `developer-experience` | Published |
| 279 | [Database] Check the settlement lookup plan with per-network fixture data | [#445](https://github.com/dev-kiki0/kikis-app/issues/445) | `testing`, `database` | Published |
| 296 | [Contracts] Provide a supported way to withdraw a pending vault admin transfer | [#446](https://github.com/dev-kiki0/kikis-app/issues/446) | `enhancement`, `smart-contracts` | Published |
| 300 | [Contracts] Include the last executable ledger in the vault upgrade runbook | [#447](https://github.com/dev-kiki0/kikis-app/issues/447) | `documentation`, `smart-contracts` | Published |
| 301 | [Docs] Describe issuer matching in the mainnet trustline checklist | [#448](https://github.com/dev-kiki0/kikis-app/issues/448) | `documentation` | Published |
| 302 | [Docs] Explain how to initialize the local agent progress file | [#449](https://github.com/dev-kiki0/kikis-app/issues/449) | `documentation` | Published |
| 303 | [MCP] Use the read-only registry credential placeholder in the MCP environment template | [#450](https://github.com/dev-kiki0/kikis-app/issues/450) | `documentation`, `mcp` | Published |
| 304 | [MCP] Expose MCP tool deadline configuration in the environment template | [#451](https://github.com/dev-kiki0/kikis-app/issues/451) | `documentation`, `mcp` | Published |
| 305 | [Web] Report invalid public app URLs during site configuration | [#452](https://github.com/dev-kiki0/kikis-app/issues/452) | `reliability` | Published |
| 306 | [Web] Keep social preview metadata accurate about session entry points | [#453](https://github.com/dev-kiki0/kikis-app/issues/453) | `documentation` | Published |
| 307 | [Web] Add a component test entry point for dashboard UI states | [#454](https://github.com/dev-kiki0/kikis-app/issues/454) | `testing` | Published |
| 308 | [Web] Explain which public dashboard settings must be present at build time | [#455](https://github.com/dev-kiki0/kikis-app/issues/455) | `documentation` | Published |
| 309 | [Workers] Explain the source and units of provider latency hints | [#456](https://github.com/dev-kiki0/kikis-app/issues/456) | `documentation`, `provider` | Published |
| 311 | [Workers] Verify the Provider B manifest keeps its HTTP and WebSocket rates aligned | [#457](https://github.com/dev-kiki0/kikis-app/issues/457) | `testing`, `provider` | Published |
| 313 | [CI] Decide how runtime dependency updates are tracked in the monorepo | [#458](https://github.com/dev-kiki0/kikis-app/issues/458) | `dependencies`, `github_actions` | Published |
| 314 | [SDK] Make SDK test discovery usable from Windows shells | [#459](https://github.com/dev-kiki0/kikis-app/issues/459) | `developer-experience`, `sdk` | Published |
| 315 | [SDK] Use the installed declaration build executable without network discovery | [#460](https://github.com/dev-kiki0/kikis-app/issues/460) | `reliability`, `sdk` | Published |
| 316 | [SDK] Distinguish a malformed paid response body from valid JSON null | [#461](https://github.com/dev-kiki0/kikis-app/issues/461) | `errors`, `sdk` | Published |
| 317 | [SDK] Cover mixed-case text media types in x402 automatic response handling | [#462](https://github.com/dev-kiki0/kikis-app/issues/462) | `testing`, `sdk` | Published |
| 318 | [Dashboard] Expose the dashboard metric's live indicator as text | [#463](https://github.com/dev-kiki0/kikis-app/issues/463) | `accessibility` | Published |
| 319 | [Web] Pause landing feed polling while the page is hidden | [#464](https://github.com/dev-kiki0/kikis-app/issues/464) | `performance` | Published |
| 216 | [React] Check settlement behavior when close is called twice from the hook | [#50](https://github.com/dev-kiki0/kikis-app/issues/50) | `bug`, `mpp-session` | Duplicate. Concurrent calls to close the same session must share one pending settlement. The existing issue explicitly requires that behavior. |
| 239 | [SDK Store] Clean up a failed lock initialization | [#30](https://github.com/dev-kiki0/kikis-app/issues/30) | `bug`, `sdk`, `security` | Duplicate. The existing file-lock issue explicitly requires cleanup when an error is thrown. |
| 312 | [CI] Exercise pack hygiene when npm returns an empty file manifest | [#182](https://github.com/dev-kiki0/kikis-app/issues/182) | `bug`, `developer-experience`, `testing` | Duplicate. An empty package file list necessarily lacks the declared entry points covered by the existing pack check issue. |
| 181 | [Dashboard] Use a transport-neutral label in the session table | [#465](https://github.com/dev-kiki0/kikis-app/issues/465) | `bug` | Published |
