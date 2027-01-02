# Local web server (v2 daemon)

HTTP server for the embedded daemon UI — **127.0.0.1 only**, `node:http` (no `ws` dependency).

## Implemented

| File                         | Role                                                  |
| ---------------------------- | ----------------------------------------------------- |
| `create-local-web-server.ts` | `startLocalWebServer` — HTTP + Socket.IO + static SPA |
| `routes.ts`                  | REST + SSE handlers (legacy; Socket.IO preferred)     |
| `stream-hub.ts`              | In-memory fan-out for `harness.stream` events         |
| `serve-static.ts`            | Serves built SPA from `client/build/`                 |

## Socket.IO events

| Event                      | Direction     | Ack | Description                     |
| -------------------------- | ------------- | --- | ------------------------------- |
| `health.get`               | client→server | yes | Daemon UI health + port         |
| `daemon.debug.state`       | client→server | yes | Chatroom-filtered daemon state  |
| `harness.history`          | client→server | yes | Historical harness stream lines |
| `harness.stream.subscribe` | client→server | yes | Subscribe to live stream        |
| `harness.stream`           | server→client | no  | Live harness stream push        |

See [ERROR_CONVENTIONS.md](../ERROR_CONVENTIONS.md) for ack/error patterns.

### AI Gateway events

All client events use the open loopback Socket.IO handshake and follow `ERROR_CONVENTIONS.md`. Inputs are Zod-validated; field errors use `error.details = { field: 'label' | 'apiKey' | 'connectionIds', message }`. Responses never contain raw connection keys.

| Event                             | Direction     | Ack | Description                                                                              |
| --------------------------------- | ------------- | --- | ---------------------------------------------------------------------------------------- |
| `aiGateway.snapshot`              | client→server | yes | Gateway status, `enabled`, connections, statuses, events, traffic, rotations, key checks |
| `aiGateway.models.list`           | client→server | yes | Grouped gateway-prefixed models with precedence                                          |
| `aiGateway.usage.get`             | client→server | yes | Usage report for every saved connection, grouped by provider, with all limits (`{}`)     |
| `aiGateway.connection.create`     | client→server | yes | Add a connection (`label`, `apiKey`)                                                     |
| `aiGateway.connection.rename`     | client→server | yes | Rename a connection                                                                      |
| `aiGateway.connection.replaceKey` | client→server | yes | Replace a connection key and clear its key check                                         |
| `aiGateway.connection.setEnabled` | client→server | yes | Enable or disable a connection                                                           |
| `aiGateway.connection.delete`     | client→server | yes | Delete a connection, clean precedence, and clear its key check                           |
| `aiGateway.connection.checkKey`   | client→server | yes | Check one saved connection key (`id`), ack `KeyCheckEntryView` or `null`                 |
| `aiGateway.precedence.set`        | client→server | yes | Save ordered connection IDs for one base model                                           |
| `aiGateway.precedence.apply`      | client→server | yes | Atomically copy one base model's saved order to other catalog base models                |
| `aiGateway.gatewayStatus`         | server→client | no  | Gateway lifecycle status push                                                            |
| `aiGateway.connectionStatus`      | server→client | no  | Connection health or cooldown push                                                       |
| `aiGateway.configChanged`         | server→client | no  | Config mutation push                                                                     |
| `aiGateway.failover`              | server→client | no  | Bounded failover event push                                                              |
| `aiGateway.traffic`               | server→client | no  | Completed request push `{ summary, entry }`                                              |
| `aiGateway.keyRotation`           | server→client | no  | Key rotation push `{ total, event }`                                                     |
| `aiGateway.keyCheck`              | server→client | no  | Key check push `{ connectionId, check }` (`null` clears)                                 |

## AI Gateway proxy

The daemon also owns a separate `node:http` proxy on `127.0.0.1:<ephemeral>` (override with `CHATROOM_AI_GATEWAY_PORT` for proof/tests only). It is not the local web server and uses its own per-start gateway token:

- **Authentication:** the proxy requires `x-chatroom-gateway-token` matching `~/.chatroom/daemon/<machineId>/ai-gateway.token` (file mode `0600`, directory `0700`, rotated each daemon start). Missing or wrong tokens return `401 { "error": "unauthorized" }` before method, route, body, disabled, or unconfigured handling. Generated OpenCode and Pi gateway providers carry the header; `providers["opencode-go"]` stays untouched. The proxy strips the header before upstream forwarding, and tokens never appear in logs, traffic, snapshots, or views.
- **Config:** `~/.chatroom/daemon/<machineId>/ai-gateway/config.json` (file mode `0600`, directory `0700`). Holds connections with raw keys locally and per-model connection precedence. Only masked previews return over Socket.IO.
- **Default-off activation:** the gateway is disabled when stored config has zero connections and enabled when any connection exists (enabled or disabled). Stored config version `1` has no enable flag; existing configs with connections start enabled with no migration. Saving the first connection activates routing live, and deleting the last connection clears routing live. The `enabled` snapshot field reflects saved connections.
- **Provider paths:** `chatroom-local-ai-gateway/<model>` routes through the gateway with precedence, session pinning, cooldowns, and failover. `opencode-go/<model>` stays direct to upstream and is never rewritten to the gateway. While the gateway is disabled, stopped, or not ready, gateway-prefixed entries are hidden from harness listings (including stale entries from already-spawned processes), and a saved gateway selection fails clearly and never falls back to `opencode-go`. While the gateway is ready and disabled, the error states that no connection is configured and names the model.
- **Disabled proxy:** while disabled, an authenticated proxy request returns `503` with `error.type = "gateway_disabled"` before route or body handling; a request without the valid gateway token returns `401` first. Rejected requests make zero upstream requests and record no traffic entry.
- **Unconfigured gateway models:** while enabled, a `chatroom-local-ai-gateway/<model>` request with no enabled connection returns `400` with `error.type = "gateway_unconfigured_model"` naming the model and the AI Gateway app, with zero upstream requests. No pass-through occurs. Wire ids with another provider prefix return `400` `gateway_provider_mismatch`.
- **Generated Pi models:** `~/.chatroom/daemon/<machineId>/ai-gateway/pi-models.json` (file mode `0600`). The runtime writes this daemon-managed file at start and on each manual model refresh even while disabled, as a dormant candidate file holding the current gateway token header. Copies user providers, leaves `providers["opencode-go"]` untouched, declares `providers["chatroom-local-ai-gateway"]` from the live gateway catalog (bundled Pi definitions are the fallback when the live catalog is unavailable), rewritten on each manual model refresh, with `headers: { "x-chatroom-gateway-token": <token> }`, and never edits `~/.pi/agent/models.json`. While disabled, active routing is absent, so Pi reads only the user models file and does not consume the dormant gateway declaration.
- **Lifecycle:** starts with the daemon in `startDaemon`; the runtime rotates the per-start gateway token and owns active routing and availability publication. A startup failure records a sanitized error state with the token redacted, clears runtime token state, active routing, and availability, and does not stop the daemon, the local web UI, direct `opencode-go` traffic, or agent spawning. The gateway stops before the local web server and persistence close.
- **Traffic observability:** `aiGateway.snapshot` includes `traffic` with four current-daemon-run counters (`total`, `firstAttemptSuccess`, `failoverSuccess`, `failed`) and a newest-first `recent` list bounded to 100 entries. Counters and entries are volatile and in-memory only; they reset on daemon restart (and start/stop) and never write to SQLite or config. They persist across disable and re-enable within one daemon run. Each valid enabled request records one metadata-only entry (`id`, `at`, base `model`, optional hashed `sessionKey`, `outcome`, ordered `attempts`, optional `failureKind`, optional `httpStatus`, `latencyMs`) and emits one `aiGateway.traffic` push with `{ summary, entry }`. Disabled `503`, invalid routes or methods, oversized bodies, body read errors, and invalid-model `400` errors are not recorded. Entries and pushes never include keys, tokens, authorization headers, prompts, request or response bodies, other headers, or raw session ids.
- **Rate-limit rotation:** a `rate_limit` or `quota` failure moves the connection to the bottom of the requested base model's stored precedence in config version `1` with no schema change or migration. The same inbound request retries the next eligible enabled connection immediately; each eligible connection is tried once per request, cooling connections stay skipped, and abort stops retry. Bumps persist across restarts; cooldown expiry, success, and key replacement do not auto-promote, and manual precedence edits override until the next failure bump. Healthy session pins stay sticky. Auth, overload, and network failures keep existing retry/status behavior without bumping or recording rotations.
- **Rotation observability:** `aiGateway.snapshot` includes `keyRotations` (`{ total, recent }`, newest-first list capped at 100) and `aiGateway.keyRotation` pushes `{ total, event }`. One metadata-only event is recorded per rate-limit or quota failure with time, base model, optional hashed session label, connection ID/label, failure kind (`rate_limit` or `quota`), optional retry target ID/label, and outcome (`success`, `failure`, or `no_next`), including when the connection is already last or a pending target fails or aborts. Rotation state is volatile for the current daemon run and resets on start/stop/restart. It never includes keys, tokens, headers, prompts, request or response bodies, or raw session ids.
- **Usage reporting:** `GET /usage` on the proxy returns `200` with a `GatewayUsageReport` after the `x-chatroom-gateway-token` check. Missing or wrong tokens return `401 { "error": "unauthorized" }`; any method other than `GET` returns `404 { "error": "not_found" }`. With zero saved connections it returns `200` with an empty provider list instead of `503`, while other paths keep `503 gateway_disabled`. The route records no traffic entry and emits no push event, and never returns key material or upstream body text.
- **Key validation:** `aiGateway.connection.checkKey` checks one saved key, enabled or disabled, with `GET /v1/usage` on the existing upstream base URL using the saved key as Bearer. It sends no model completion request and consumes no model tokens. Default timeout is 5000 ms and the response body cap is 64 KiB. Results are `valid`, `invalid`, `rate_limited`, or `could_not_verify` with a sanitized reason, optional HTTP status, and last-checked time. Pending and final states appear in `keyChecks` and via `aiGateway.keyCheck` pushes; one check runs per connection at a time, and different connections run independently. Replacing a key or deleting a connection aborts and clears its check, discards stale completions with a `null` push, and start/stop clears all check state. Validation never changes precedence, enabled state, cooldowns, failure status, pins, traffic, failover events, or rotations, and never exposes key material.
- **Logs:** proxy logs contain method, normalized path, model, connection ID, outcome, status, latency, and failure kind only. Sanitized rotation log lines add model, connection ID, failure kind, outcome, and target ID. Logs never contain keys, tokens, prompt content, or raw response bodies.

## Canonical log viewer data path

The Logs module uses SQLite-backed `logs.history`, `logs.stream`, `logs.dimensions`, and `chatrooms.list` socket events. Harness output flows through `onLogLine` → `AgentProcessManager.logSink` → `createLogServer` → SQLite. The older `harness.stream` stack remains legacy and has no current producers feeding the log viewer.

Additional events: `logs.history` and `logs.dimensions` require `chatroomId`, `fromTimestamp`, and `toTimestamp`. A request that omits either bound returns `{ ok: false }` before any query runs. `logs.history` accepts `role` and `harness` filters. `logs.dimensions` returns the Role and Harness values for the chatroom inside that window. `chatrooms.list` returns owned chatrooms for filtering.

## Routes

| Method | Path                                   | Description                                               |
| ------ | -------------------------------------- | --------------------------------------------------------- |
| `GET`  | `/health`                              | `{ status: 'ok', service: 'v2-local-web' }`               |
| `GET`  | `/api/harness/history?harness=&limit=` | Historical `harness.stream` lines from `PersistenceStore` |
| `GET`  | `/events/harness-stream`               | SSE live stream (EventSource-compatible)                  |

The local web server is open on `127.0.0.1` by POC decision. Static assets, `GET /health`, `/api/*`, `/events/*`, and every Socket.IO handshake work with no token header, query parameter, `auth.token`, or URL fragment.

- **No token file:** the daemon creates and reads no `local-web.token` file. Stale token files from older builds are ignored and left untouched.
- **Printed URL:** the daemon prints `Local web UI: http://127.0.0.1:<port>/` with no fragment. `chatroom debug` and the `open-daemon-logs` action use the fragmentless loopback URL. The `open-ai-gateway` action opens `http://127.0.0.1:<port>/?tab=ai-gateway` on the daemon host with no chatroom id or token fragment.
- **Loopback only:** the server still rejects any bind host other than `127.0.0.1`.
- **Accepted risk:** any local process that can reach loopback can call the local web API and management events. The separate AI Gateway inference proxy keeps its per-start token, as described above.

## Does not belong here

| Kind             | Home instead                                        |
| ---------------- | --------------------------------------------------- |
| React components | `local-web/client/`                                 |
| Event production | `domain/usecase/` + `infrastructure/local/harness/` |
| Convex           | `infrastructure/convex/`                            |

## Binding

Always `host: '127.0.0.1'`. Rejects `0.0.0.0` and other hosts.

## Data sources

1. Live `harness.stream` via `stream-hub` (tapped from `publisher-registry`)
2. Historical rows from the SQLite persistence repository (`daemon/infrastructure/repository/persistence/`)
