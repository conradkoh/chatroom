# AI Gateway (daemon module)

Local loopback proxy and connection router for the `chatroom-local-ai-gateway` provider. The daemon starts it with `startDaemon` and stops it before the local web server.

## Activation lifecycle

- The gateway is disabled by default. Enabled state derives from the stored config: zero saved connections means disabled, and any saved connection (enabled or disabled) means enabled. Stored config version `1` has no enable flag and needs no migration; an existing config with connections starts enabled.
- While disabled, the runtime is `ready` with `enabled: false`. It does not publish active routing or provider declarations to OpenCode or Pi. The dedicated Pi models file stays dormant at its daemon-managed path: Pi reads the user models file when active routing is absent, so it never consumes the gateway provider.
- `AIGatewayRuntime` is the only publisher of active routing and availability. It publishes routing on start when connections exist, updates it after every config mutation, and clears it on stop, start failure, or the last deletion.
- Saving the first connection activates routing live without a daemon restart. Deleting the last connection disables the gateway live and clears routing. Disabling one or all saved connections keeps `enabled: true` and keeps the provider listed; requests then use the existing all-connections-unavailable behavior.
- The loopback proxy listener stays bound while disabled. It rejects every request with `503` and `error.type = "gateway_disabled"` before route or body handling. It makes zero upstream requests and records no traffic entry.

## Provider paths

- `chatroom-local-ai-gateway/<model>` routes through the local gateway with configured connections, precedence, session affinity, cooldowns, and failover. Variant tags stay `chatroom-local-ai-gateway/<model>[variant=...]` for `opencode-sdk` and `chatroom-local-ai-gateway/<model>[thinking=...]` for `pi-sdk`.
- `opencode-go/<model>` stays direct to upstream with the caller's existing OpenCode and Pi configuration. The child OpenCode env and generated Pi models file never rewrite `providers["opencode-go"]`.
- Both harness listings show `opencode-go` and `chatroom-local-ai-gateway` models only while the gateway is enabled and ready. `opencode-sdk` listings also require a non-empty OpenCode catalog: when that catalog is unavailable, gateway entries are omitted from OpenCode listings and a saved OpenCode gateway selection fails before spawn or session creation with the catalog-unavailable error. `pi-sdk` uses bundled definitions, so its gateway listings stay available while the gateway is enabled and ready even when only the OpenCode catalog is missing. OpenCode and Pi adapters also filter stale `chatroom-local-ai-gateway` entries from already-spawned processes while active routing is absent, and they keep `opencode-go` entries unchanged.
- When the gateway is stopped, failed (including unavailable Pi definitions), or disabled, gateway entries are omitted from both listings. A saved gateway selection fails before spawn or session creation with a clear error and never falls back to `opencode-go`. When the gateway is ready and disabled, the error is `AI Gateway is disabled because no connection is configured. Add a connection in the AI Gateway app to run model <model>.` When the gateway is not ready, the error names the AI Gateway as unavailable.
- A `chatroom-local-ai-gateway/<model>` request while enabled with no enabled connection returns `400` with `error.type = "gateway_unconfigured_model"`, names the model and the AI Gateway app, and sends zero upstream requests. The gateway does not pass through unconfigured requests.
- A wire model with another provider prefix returns `400` with `error.type = "gateway_provider_mismatch"`. Bare base model ids and gateway-prefixed ids are accepted and resolved to the base model id.
- Precedence stays keyed by base model id (for example `deepseek-v4.1-flash`) in stored config version `1`. The AI Gateway read model carries `baseModel` and `model` (`chatroom-local-ai-gateway/<baseModel>`). Existing saved precedence loads with no migration.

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
| `harness/` | OpenCode child-env routing, generated Pi models file, selection pre-check         |
| `socket/`  | Token-gated `aiGateway.*` Socket.IO handlers and Zod input validation             |

## Does not belong here

| Kind                                                        | Home instead                       |
| ----------------------------------------------------------- | ---------------------------------- |
| Local web server transport and static assets                | `../local-web/server/`             |
| Harness spawn and SDK session code                          | `../infrastructure/local/harness/` |
| Daemon composition and shutdown ordering                    | `../entry/start-daemon.ts`         |
| User config edits (`~/.config/opencode/*`, `~/.pi/agent/*`) | Forbidden; never mutate them       |

## Entry

`index.ts` is the public slice entry. It exports the runtime factory, shared types (including `GATEWAY_PROVIDER_ID` and traffic types), socket handler registration, the OpenCode env helper (`applyActiveOpencodeGatewayEnv`), the Pi runtime options helper (`getActivePiModelRuntimeOptions`), the saved-selection pre-check (`assertGatewayModelSelection`), and active routing and availability accessors (`setActiveAIGatewayRouting`, `getActiveAIGatewayRouting`, `getActiveAIGatewayOpencodeModels`, `setActiveAIGatewayAvailability`, `getActiveAIGatewayAvailability`).

## Boundaries

- Only the `chatroom-local-ai-gateway` provider routes through the gateway. There is no cross-model fallback, pass-through upstream access, remote sync, SQLite, keychain, or persisted failover history.
- Provider definitions are immutable for one daemon run. Configuration changes affect activation, precedence, and pins, not model definitions.
- Raw connection keys live only in `config.json`. Connection views, snapshots, HTTP errors, failover events, traffic entries, push events, and logs expose masked keys or labels only.
- `config.json` (`~/.chatroom/daemon/<machineId>/ai-gateway/config.json`) and `pi-models.json` (`~/.chatroom/daemon/<machineId>/ai-gateway/pi-models.json`) use file mode `0600` and directory mode `0700`. The runtime writes the Pi models file with a loopback provider declaration at start even while disabled; active routing stays absent so Pi reads only the user models file until activation. The generated Pi models file preserves user providers and declares `providers["chatroom-local-ai-gateway"]`; it never writes `~/.pi/agent/models.json`.
- The proxy binds to `127.0.0.1` only and accepts loopback requests without a gateway token for this POC. Local web management routes and Socket.IO still require the local web token. A stale `x-chatroom-gateway-token` header is ignored and stripped before upstream forwarding.
- Startup failure records a sanitized error state, clears active routing and availability, and resets traffic. It does not stop the daemon, local web UI, direct `opencode-go` path, or agent spawn.
- Session pins, connection health, cooldowns, the 100-entry failover ring, traffic counters, and the 100-entry recent traffic list are volatile for one daemon run.

## Tests

Focused suites sit next to each source file as `*.test.ts`. Run them with:

```bash
pnpm --filter chatroom-cli exec vitest run src/daemon/ai-gateway
```
