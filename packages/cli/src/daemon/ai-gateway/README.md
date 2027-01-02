# AI Gateway (daemon module)

Local loopback proxy and connection router for the `chatroom-local-ai-gateway` provider. The daemon starts it with `startDaemon` and stops it before the local web server.

## Harness integration requirements

Every new harness must integrate with the local AI Gateway when its SDK supports a custom base URL or provider declaration. The harness must list the gateway models so they appear in the model selector.

Follow these steps to integrate a harness:

1. Add a `<harness>-routing.ts` helper under `../infrastructure/local/harness/gateway-routing/` for the provider declaration, child environment, or daemon-managed file.
2. Add the harness model definitions to `ActiveAIGatewayConfig` in `../infrastructure/local/harness/gateway-routing/active-routing.ts`, and publish them from `AIGatewayRuntime`. The runtime is the only publisher (see [Activation lifecycle](#activation-lifecycle)).
3. Add the harness id to the `GatewayHarness` union in `../infrastructure/local/harness/gateway-routing/selection.ts`. Extend `assertGatewayModelSelection(model, harness)` to check the harness model catalog.
4. Include the `chatroom-local-ai-gateway` provider and models in the main-room `listModels()` and the direct-harness `listProviders()` while the gateway is enabled and ready. Omit the gateway entries when active routing is absent. Filter stale gateway entries from already-spawned processes. Keep the direct provider entries unchanged.
5. Call `assertGatewayModelSelection(model, harness)` in `spawn()`, `newSession()`, and `resumeSession()` before a child process or session starts. `resumeTurn()` reuses the model chosen at spawn and takes no model argument. A saved gateway selection must fail with a clear error and must not fall back to the direct provider.
6. Add focused tests for gateway listing, stale-entry filtering, and selection refusal.

### Gateway exception

Use an exception only when the harness SDK cannot accept a custom base URL or provider declaration. Record the exception in these places:

1. Leave the harness id out of `GatewayHarness`.
2. Do not list `chatroom-local-ai-gateway` models for the harness.
3. State the SDK limitation in the harness section of `packages/cli/README.md` and in the "Existing harness reference" table (section 7) of `../infrastructure/local/harness/services/HARNESS_GUIDE.md`.
4. Record the limitation and the reason in the harness design note under `memory/architecture/`.

Current gateway integrations are `opencode-sdk`, `pi-sdk`, and `deepseek-sdk`. `claude-sdk`, `cursor-sdk`, `codex-sdk`, and `antigravity-sdk` have no gateway integration today. These gaps are existing limitations. They are not acceptable for a new harness.

## Activation lifecycle

- The gateway is disabled by default. Enabled state derives from the stored config: zero saved connections means disabled, and any saved connection (enabled or disabled) means enabled. Stored config version `1` has no enable flag and needs no migration; an existing config with connections starts enabled.
- While disabled, the runtime is `ready` with `enabled: false`. It does not publish active routing or provider declarations to OpenCode, Pi, or DeepSeek. The dedicated Pi models file stays dormant at its daemon-managed path: Pi reads the user models file when active routing is absent, so it never consumes the gateway provider.
- `AIGatewayRuntime` is the only publisher of active routing and availability. It publishes routing on start when connections exist, on a manual model refresh, and after every config mutation. It clears routing on stop, start failure, or the last deletion.
- Saving the first connection activates routing live without a daemon restart. Deleting the last connection disables the gateway live and clears routing. Disabling one or all saved connections keeps `enabled: true` and keeps the provider listed; requests then use the existing all-connections-unavailable behavior.
- The loopback proxy listener stays bound while disabled. Every request still requires the per-start gateway token first; an authenticated request while disabled returns `503` with `error.type = "gateway_disabled"` before route or body handling. It makes zero upstream requests and records no traffic entry.
- The runtime rotates the gateway token and holds it while ready, including while disabled. Saving the first connection publishes active routing with the same held token; no new token write or rotation is needed.

## Proxy authentication

- `AIGatewayRuntime` writes a fresh per-start token to `~/.chatroom/daemon/<machineId>/ai-gateway.token` (file mode `0600`, directory mode `0700`, atomic write and rename). A restart rotates the token and overwrites the file. The token has 32 random bytes encoded as base64url.
- Every proxy request must send `x-chatroom-gateway-token` with the current token. Missing, empty, wrong, or stale tokens return `401 { "error": "unauthorized" }` before method, route, body, disabled, or unconfigured handling. Rejected requests make zero upstream requests and record no traffic entry or rotation.
- Generated OpenCode `OPENCODE_CONFIG_CONTENT` and Pi gateway provider declarations include `headers: { "x-chatroom-gateway-token": <token> }` for `chatroom-local-ai-gateway` only. `providers["opencode-go"]` stays untouched. Active routing carries `{ baseUrl, token }` only while the gateway is ready and enabled.
- The proxy strips `x-chatroom-gateway-token` before upstream forwarding. Tokens never appear in logs, traffic entries, rotation events, key-check results, connection views, snapshots, or error messages. A start failure replaces the token with `[redacted]` and clears runtime token state.
- The proxy forwards an inbound `x-opencode-session` header upstream unchanged and hashes its value into `sessionKey` for connection pinning. Raw session ids never appear in traffic entries, logs, snapshots, or errors.
- The dormant Pi models file written while disabled carries the gateway token header at its daemon-managed path. Pi does not read it until active routing is published.

## Provider paths

- `chatroom-local-ai-gateway/<model>` routes through the local gateway with configured connections, precedence, session affinity, cooldowns, and failover. Variant tags stay `chatroom-local-ai-gateway/<model>[variant=...]` for `opencode-sdk` and `chatroom-local-ai-gateway/<model>[thinking=...]` for `pi-sdk` and `deepseek-sdk` (DeepSeek levels `off`, `low`, `high`, `max`).
- `opencode-go/<model>` stays direct to upstream with the caller's existing OpenCode and Pi configuration. The child OpenCode env and generated Pi models file never rewrite `providers["opencode-go"]`.
- The `opencode-sdk` and `pi-sdk` listings show `opencode-go` and `chatroom-local-ai-gateway` models only while the gateway is enabled and ready. `opencode-sdk` listings also require a non-empty OpenCode catalog: when that catalog is unavailable, gateway entries are omitted from OpenCode listings and a saved OpenCode gateway selection fails before spawn or session creation with the catalog-unavailable error. The live gateway catalog is the source of truth for the `pi-sdk` gateway definitions. A live id that matches a bundled Pi definition reuses the bundled definition unchanged. A live-only id is synthesized from the live fields. When the live catalog is empty or unavailable, the definitions fall back to the bundled set, so its gateway listings stay available while the gateway is enabled and ready even when only the OpenCode catalog is missing. OpenCode and Pi adapters also filter stale `chatroom-local-ai-gateway` entries from already-spawned processes while active routing is absent, and they keep `opencode-go` entries unchanged.
- When the gateway is stopped, failed (including unavailable Pi definitions), or disabled, gateway entries are omitted from these harness listings. A saved gateway selection fails before spawn or session creation with a clear error and never falls back to `opencode-go`. When the gateway is ready and disabled, the error is `AI Gateway is disabled because no connection is configured. Add a connection in the AI Gateway app to run model <model>.` When the gateway is not ready, the error names the AI Gateway as unavailable.
- A `chatroom-local-ai-gateway/<model>` request while enabled with no enabled connection returns `400` with `error.type = "gateway_unconfigured_model"`, names the model and the AI Gateway app, and sends zero upstream requests. The gateway does not pass through unconfigured requests.
- A wire model with another provider prefix returns `400` with `error.type = "gateway_provider_mismatch"`. Bare base model ids and gateway-prefixed ids are accepted and resolved to the base model id.
- Precedence stays keyed by base model id (for example `deepseek-v4.1-flash`) in stored config version `1`. The AI Gateway read model carries `baseModel` and `model` (`chatroom-local-ai-gateway/<baseModel>`). Existing saved precedence loads with no migration.

## DeepSeek Harness provider declaration

- The live gateway catalog is the source of truth for the DeepSeek gateway definitions in `infrastructure/local/harness/gateway-routing/deepseek-routing.ts`. A live id that matches a static DeepSeek definition reuses it; any other live base model is synthesized with `id`, `name`, valid integer `limit` values, `reasoningEfforts` from live variants matching `low`, `high`, and `max` with `off: null`, and `thinkingFormat: 'openai'`. An empty or unavailable live catalog falls back to the static definitions. The static definition is `deepseek-v4.1-flash` (`DeepSeek V4.1 Flash`) with reasoning levels `off`, `low`, `high`, and `max`. The direct `deepseek-official` provider reads no OpenCode or Pi catalog.
- At start and on a manual model refresh the runtime writes the daemon-managed patch layer `~/.chatroom/daemon/<machineId>/ai-gateway/deepseek-gateway.patch.yml` while DeepSeek definitions are non-empty. The file uses mode `0600` and its directory mode `0700` with an atomic temp-file write and rename. Empty definitions log a warning, do not fail gateway start, and remove a stale patch file best-effort. A failed write at start logs and clears the state; a failed write during a manual refresh logs and keeps the previous definitions and patch path.
- The patch inserts one `@deepseek-ai/dsh-llm-pi-ai/provider` row (`id: llm-pi-ai-chatroom-gateway`) so user routes stay intact. Its config sets `provider: chatroom-local-ai-gateway`, `api: openai-completions`, `baseURL: <loopback>/v1`, `apiKeyEnv: CHATROOM_LOCAL_AI_GATEWAY_API_KEY`, route-level `compat.thinkingFormat: deepseek`, per-model `compat.thinkingFormat: openai` on synthesized live-only entries, the `x-chatroom-gateway-token: !!js process.env.CHATROOM_LOCAL_AI_GATEWAY_TOKEN` and `x-opencode-session: !!js process.env.CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID` header expressions, and the DeepSeek model list. The file holds the env expressions only; neither the token value nor the session value appears in the patch file, process arguments, logs, errors, or snapshots.
- A gateway-route DeepSeek child receives `--patch <path>` plus `CHATROOM_LOCAL_AI_GATEWAY_TOKEN` (the current per-start token), `CHATROOM_LOCAL_AI_GATEWAY_API_KEY` (the non-secret value `chatroom-local-ai-gateway`; the proxy replaces `authorization` with the stored connection key), and `CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID` (the child's stable session id) only while active routing exists with non-empty DeepSeek definitions and a published patch path. The patch supplies the session id as `x-opencode-session`; the upstream requires that header, and the gateway forwards it and hashes it into `sessionKey` for pinning. A `deepseek-official` child gets neither the patch nor the gateway env vars, even when the parent environment sets them. A child reads `--patch` at process start; a running child keeps its loaded patch and route, and a refreshed patch applies to new sessions.
- `deepseek-sdk` listings show `deepseek-official` models always and the live gateway base models (plus DeepSeek thinking variants where mapped) on the `chatroom-local-ai-gateway` provider only while active routing exists with non-empty DeepSeek definitions. Clearing routing hides gateway entries on the next listing call. The adapter also filters stale gateway entries from already-spawned processes while active routing is absent.
- When routing exists with no DeepSeek gateway definitions, `assertGatewayModelSelection(model, 'deepseek-sdk')` throws `AI Gateway model catalog is unavailable, so model <model> cannot run. Retry when the DeepSeek gateway model definitions are available.` The existing disabled and unavailable messages stay unchanged, and no selection falls back to the direct provider.

## Bulk precedence apply

- The socket event `aiGateway.precedence.apply` accepts `{ sourceBaseModel, sourceConnectionIds, targetBaseModels }` and returns `{ sourceBaseModel, updatedBaseModels }` in `targetBaseModels` order. Model IDs normalize to base model IDs with the existing precedence normalization.
- The runtime validates the source model and every target model against the currently loaded model catalog. It rejects an empty model, duplicate or source targets, unknown models, invalid or empty source connections, and a source order that differs from the stored source list. Every rejection returns `validation_error` and changes no config or pin.
- One config-store mutation replaces each changed target's `precedence[target]` with the exact validated source order, including disabled connections. Targets that already match the source order are skipped and left out of `updatedBaseModels`. The source model and unlisted models stay unchanged.
- The store writes the existing version `1` config in one atomic file write. Validation or write failure leaves all target orders, current runtime state, and pins unchanged. The runtime emits one existing `aiGateway.configChanged` push after a successful commit and adds no new push event.
- After a successful commit, the runtime invalidates session pins only for connection IDs removed from each changed target's previous list, matching manual `aiGateway.precedence.set`. Retained connections, skipped targets, and the source keep their pins. Apply changes no traffic entry or counter, failover event, key rotation, key check, connection status, cooldown, enabled state, key, label, or active routing.

## Rate-limit rotation and in-request retry

- A `rate_limit` or `quota`/exhaustion failure moves the failed connection to the bottom of the requested base model's stored precedence list. The bump writes the existing version `1` config with no schema change or migration. Other model lists stay unchanged, missing connections are not added, already-last connections keep their order, and enabled state, key, label, failure status, and cooldown stay unchanged.
- The bump happens when the failure is recorded, with or without a cooldown hint. It persists across daemon restarts. Cooldown expiry, a later success, and key replacement do not promote the connection; only a manual `precedence.set` or a later failure bump changes its position. Manual reorder saves the full order and wins until the next failure bump.
- The same inbound request retries immediately on the next eligible enabled connection. Each eligible connection is tried at most once per request in candidate order. Cooling connections stay skipped, an aborted request stops retry, and retry stops before response streaming starts. The client sees `503` only when no eligible connection succeeds. A single configured connection and `400 gateway_unconfigured_model` behavior stay unchanged. A bump applies to later requests; the current request keeps its original candidate order.
- Session pinning stays sticky. A bump does not move or invalidate a healthy pin; a failure keeps the existing failover behavior, and a successful failover re-pins to the serving connection.
- Only `rate_limit` and `quota` failures bump and record rotations. `auth`, `overload`, and `network` failures keep existing retry and status behavior without a bump or rotation. Non-connection client errors return without retry.
- A `quota` failure may also occur on `403` when the response body carries quota markers; `classifyGatewayResponse` still decides the failure kind.
- `GatewaySnapshot.keyRotations` carries `{ total, recent }`, where `total` counts every rate-limit or quota failure that enters bump handling and `recent` is a newest-first copy list capped at 100. Each `KeyRotationEventView` stores `id`, `at`, base `model`, optional hashed `sessionKey`, `connectionId`, `connectionLabel`, `failureKind` (`rate_limit` or `quota`), optional `retryTargetConnectionId` and `retryTargetLabel`, and `outcome` (`success`, `failure`, or `no_next`).
- One rotation event is recorded for every rate-limit or quota failure. A failure records one event even when the connection is already last and stored order does not change; the outcome follows the target attempt when another eligible target exists (including a pinned session) or is `no_next` with no retry target when no eligible target remains. A pending failure records `success` when the target connection succeeds and `failure` when the target fails, returns a client error, aborts, or is prevented by a client abort. All rate-limited connections in one request record events in failure order with no retry loop.
- Rotation events emit live `aiGateway.keyRotation` pushes with `{ total, event }` and remain visible alongside existing failover events and traffic attempts. Rotations are metadata-only and volatile for the current daemon run; they reset on runtime start and stop (including restart). They never include API keys, tokens, headers, prompts, request or response bodies, or raw session ids. Proxy logs may include a sanitized `key_rotation` line with model, connection ID, failure kind, outcome, and target ID only.

## Key validation

- `AIGatewayRuntime.checkConnectionKey({ id })` checks one saved connection key, enabled or disabled. The socket event `aiGateway.connection.checkKey` accepts Zod input `{ id }` and returns an ack with a `KeyCheckEntryView` result or `null` when a result became stale. An unknown connection returns the existing `not_found` error.
- The probe calls `GET /v1/usage` on the configured upstream base URL with the saved key as `Authorization: Bearer <key>` and `Accept: application/json`, with an empty body. It sends no model completion request and consumes no model tokens. The default timeout is 5000 ms (`keyCheckTimeoutMs` is a test option), and the response body is capped at 64 KiB.
- The pure classifier maps a probe to `valid`, `invalid`, `rate_limited`, or `could_not_verify`. Healthy `2xx` usage meters or malformed `2xx` bodies return `valid` with reason `Key accepted`; a `2xx` meter with `status: "rate-limited"` or `percent >= 100` returns `rate_limited` with the meter name and optional reset time. `401` returns `invalid`; `402` and `429` return `rate_limited`; `403` returns `rate_limited` for usage-limit markers or text and `invalid` for entitlement or auth rejection; `400` with an auth marker returns `invalid`; `408`, `409`, `5xx`, and other unexpected statuses return `could_not_verify`; timeout and network failures return `could_not_verify` with sanitized text. An aborted probe is discarded.
- `KeyCheckEntryView` stores `connectionId`, `status` (`checking`, `valid`, `invalid`, `rate_limited`, or `could_not_verify`), `startedAt`, and optional `checkedAt`, `httpStatus`, and `reason`. Reasons are constructed from status codes, sanitized meter names, and error codes only; no key, header, or raw body text appears in results, pushes, errors, logs, or snapshots.
- The runtime tracks one in-flight check promise per connection. A second call during the same check returns the existing promise with no second upstream request. Checks on different connections run independently. Pending and final states push `aiGateway.keyCheck` with `{ connectionId, check }`; a `null` check clears the row state.
- `GatewaySnapshot.keyChecks` lists stored entries for the current run; an absent entry means no result. `checking` shows while the probe runs, and a final entry replaces it.
- Replacing a key or deleting a connection aborts any in-flight check, increments the connection's generation, clears stored state, and emits a `null` check push. A stale completion is discarded and returns `null` without overwriting newer state. Renaming, enabling or disabling, and precedence changes keep the existing result.
- Validation is diagnostic only. It never changes precedence, enabled state, cooldowns, failure status, session pins, traffic counters, failover events, or rotation state, and it emits no `configChanged` push. Results stay volatile in memory for the current daemon run and clear on start, stop, and restart.

## Usage reporting

- `GET /usage` on the loopback proxy returns a `GatewayUsageReport` after the `x-chatroom-gateway-token` check and before the zero-connection guard. A missing or wrong token returns `401 { "error": "unauthorized" }` and makes zero upstream requests. Any method other than `GET` on `/usage` returns `404 { "error": "not_found" }`. With zero saved connections the route returns `200` with `providers: []` and makes zero upstream requests; all other paths keep the existing statuses, including `503 gateway_disabled` while disabled.
- `aiGateway.usage.get` accepts the strict empty payload `{}` and acks `{ ok: true, data: GatewayUsageReport }`; an invalid payload or a missing runtime acks `{ ok: false, error }`. The CLI command `chatroom gateway usage` reads this event through `requestLocalDaemon`; it needs no authentication.
- `GatewayUsageReport` carries `fetchedAt` and `providers[]` in registry order. Each provider carries `providerId`, `label`, and its connections in snapshot order. Each connection carries `connectionId`, `label`, `enabled`, `status` (`ok`, `not_covered`, `invalid_key`, or `unavailable`), `meters[]`, and optional `httpStatus` and `reason`. `meters` is non-empty only when `status` is `ok`; `reason` is present only when `status` is not `ok`. Every saved connection appears exactly once, including disabled connections.
- The provider port is `UsageProvider` (`id`, `label`, `fetchUsage({ apiKey, signal, timeoutMs })`). `createUsageProviderRegistry(upstream)` is the one place that binds connections to providers: config version `1` has no provider field, so every saved connection resolves to OpenCode Go (`opencode-go`). A later provider field changes only the resolver.
- `collectGatewayUsage` probes every saved connection in parallel with `Promise.all`, so wall time is bounded by the per-connection timeout, not by the connection count. The default timeout is 5000 ms (`usageTimeoutMs` is the runtime option and `DEFAULT_USAGE_TIMEOUT_MS` the constant); the response body cap is 64 KiB. Each probe sends one `GET /v1/usage` with `Authorization: Bearer <key>` and `Accept: application/json` and retries nothing. A caller signal aborts in-flight probes; the proxy sends no response after an abort.
- The OpenCode Go adapter reads meters under `usage` or at the top level. `rolling`, `weekly`, and `monthly` appear in that order; unknown meters follow in response order. Names are sanitized, `percent` is a finite number when present, `resetsAt` is ISO 8601 when present, and a meter with one recognized field still appears. A `401` maps to `invalid_key`; a `403` maps to `not_covered` without reading body text; `429`, malformed `2xx`, timeout, network failure, and abort map to `unavailable` with static reasons (`Malformed usage response`, `Rate limited (HTTP 429)`, `Upstream error (HTTP <status>)`, `Unexpected response (HTTP <status>)`, `Timed out after <n> ms`, `Network error (<code>)`, and `Request aborted`).
- A usage read is volatile and stateless. It reads the in-memory config snapshot, records no traffic entry, emits no push event, and never changes config, precedence, enabled state, cooldowns, failure state, session pins, traffic counters, failover events, key rotations, key checks, or active routing. It stores no usage data, and it does not cache, coalesce, or retry requests.
- The report, reasons, logs, and errors never contain `apiKey`, `maskedKey`, the gateway token, request headers, or raw upstream body text. Reasons are built from status codes, sanitized meter names, and error codes only.

## Traffic observability

- The runtime keeps a volatile traffic read model for the current daemon run. `GatewaySnapshot` carries `enabled` and `traffic`; `traffic` has a summary with four counters (`total`, `firstAttemptSuccess`, `failoverSuccess`, `failed`) and a newest-first `recent` list of at most 100 entries.
- Counters map each completed valid request: `success` increments `total` and `firstAttemptSuccess`; `failover_success` increments `total` and `failoverSuccess`; every other outcome (`all_failed`, `unconfigured`, `client_error`, `aborted`) increments `total` and `failed`.
- Each traffic entry stores operational metadata only: `id`, `at`, base `model`, optional hashed `sessionKey`, `outcome`, ordered `attempts` (`connectionId`, `label`, optional `kind` and `status`), optional `failureKind` for `all_failed`, optional `httpStatus`, and `latencyMs`. Records never store API keys, gateway tokens, authorization headers, prompts, request or response bodies, other headers, or raw session ids.
- The proxy records exactly one entry for each valid enabled request. Disabled `503 gateway_disabled` rejections, invalid routes or methods, oversized bodies, body read errors, and invalid-model `400` errors are not recorded. Aborted requests record `aborted` only when no outcome was recorded earlier; success is recorded before response piping starts, so a success response stays `success` if the client disconnects while streaming.
- Traffic and counters stay in memory only. They are not written to SQLite or config files. They reset on daemon start and stop (including restart) and persist across disable and re-enable within the same daemon run.
- Each completed valid request emits one `aiGateway.traffic` push event with `{ summary, entry }` after the entry is recorded. The snapshot and push event contain the same metadata-only entry.

## Belongs here

| Subfolder  | Role                                                                              |
| ---------- | --------------------------------------------------------------------------------- |
| `config/`  | Config file store, owner-only file writes, Zod schemas, port lookup               |
| `runtime/` | Loopback HTTP proxy, protocol mapping, failure classification, cooldowns, routing |
| `socket/`  | `aiGateway.*` Socket.IO handlers and Zod input validation                         |

Shared routing helpers, the Pi models file, the DeepSeek patch layer, and model definitions live in `../infrastructure/local/harness/gateway-routing/`.

## Does not belong here

| Kind                                                        | Home instead                       |
| ----------------------------------------------------------- | ---------------------------------- |
| Local web server transport and static assets                | `../local-web/server/`             |
| Harness spawn and SDK session code                          | `../infrastructure/local/harness/` |
| Daemon composition and shutdown ordering                    | `../entry/start-daemon.ts`         |
| User config edits (`~/.config/opencode/*`, `~/.pi/agent/*`) | Forbidden; never mutate them       |

## Entry

`index.ts` is the public slice entry. It exports the runtime factory, shared types (including `GATEWAY_PROVIDER_ID`, traffic types, and the usage report views), socket handler registration, the OpenCode env helper (`applyActiveOpencodeGatewayEnv`), the Pi runtime options helper (`getActivePiModelRuntimeOptions`), the saved-selection pre-check (`assertGatewayModelSelection`), active routing and availability accessors (`setActiveAIGatewayRouting`, `getActiveAIGatewayRouting`, `getActiveAIGatewayOpencodeModels`, `getActiveAIGatewayDeepseekModels`, `getActiveAIGatewayDeepseekPatchPath`, `setActiveAIGatewayAvailability`, `getActiveAIGatewayAvailability`), and the DeepSeek gateway env constants (`DEEPSEEK_GATEWAY_TOKEN_ENV`, `DEEPSEEK_GATEWAY_API_KEY_ENV`, `DEEPSEEK_GATEWAY_API_KEY_VALUE`).

The shared routing helpers live in `../infrastructure/local/harness/gateway-routing/`. Harness adapters and the gateway runtime both import them there, so the slice depends on infrastructure and infrastructure does not import the slice.

## Boundaries

- Only the `chatroom-local-ai-gateway` provider routes through the gateway. There is no cross-model fallback, pass-through upstream access, remote sync, SQLite, keychain, or persisted failover history.
- Provider definitions follow the live catalog at start and on a manual model refresh for both Pi and DeepSeek. The catalog cache clears on a manual refresh and on stop. A manual refresh rewrites `pi-models.json` and the DeepSeek patch, updates active routing, and runs before harness discovery. Configuration changes affect activation, precedence, and pins, not model definitions.
- Raw connection keys live only in `config.json`. Connection views, snapshots, HTTP errors, failover events, traffic entries, key rotation events, key check entries, push events, and logs expose masked keys or labels only.
- `config.json` (`~/.chatroom/daemon/<machineId>/ai-gateway/config.json`), `pi-models.json` (`~/.chatroom/daemon/<machineId>/ai-gateway/pi-models.json`), `deepseek-gateway.patch.yml` (`~/.chatroom/daemon/<machineId>/ai-gateway/deepseek-gateway.patch.yml`), and `ai-gateway.token` (`~/.chatroom/daemon/<machineId>/ai-gateway.token`) use file mode `0600` and directory mode `0700`. The DeepSeek patch file carries the `!!js` env expression for the gateway token header and never the token value; it inserts a provider row and never rewrites `~/.dsh` or a user-owned DeepSeek file. The runtime writes the Pi models file with a loopback provider declaration and gateway token header at start and on a manual model refresh, even while disabled; active routing stays absent so Pi reads only the user models file until activation. The runtime also rewrites the DeepSeek patch on a manual model refresh. The Pi models file and the DeepSeek patch both keep mode `0600`. The generated Pi models file preserves user providers and declares `providers["chatroom-local-ai-gateway"]`; it never writes `~/.pi/agent/models.json`.
- The proxy binds to `127.0.0.1` only and requires `x-chatroom-gateway-token` matching the per-start token file. The local web management surface (UI, `/api/*`, `/events/*`, and Socket.IO) is open on loopback by POC decision and requires no token.
- Startup failure records a sanitized error state with the token redacted, clears runtime token state, active routing, and availability, and resets traffic. It does not stop the daemon, local web UI, direct `opencode-go` path, or agent spawn.
- Session pins, connection health, cooldowns, the 100-entry failover ring, traffic counters, the 100-entry recent traffic list, key rotation counter and list, and key check results are volatile for one daemon run. Automatic precedence bumps are the only request-failure mutation persisted to `config.json`.

## Tests

Focused suites sit next to each source file as `*.test.ts`. Run them with:

```bash
pnpm --filter chatroom-cli exec vitest run src/daemon/ai-gateway
```
