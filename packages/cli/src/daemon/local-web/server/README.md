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

All client events are token-gated by the existing Socket.IO handshake and follow `ERROR_CONVENTIONS.md`. Inputs are Zod-validated; field errors use `error.details = { field: 'label' | 'apiKey' | 'connectionIds', message }`. Responses never contain raw connection keys.

| Event                             | Direction     | Ack | Description                                                                              |
| --------------------------------- | ------------- | --- | ---------------------------------------------------------------------------------------- |
| `aiGateway.snapshot`              | client→server | yes | Gateway status, `enabled`, connections, statuses, events, traffic, rotations, key checks |
| `aiGateway.models.list`           | client→server | yes | Grouped gateway-prefixed models with precedence                                          |
| `aiGateway.connection.create`     | client→server | yes | Add a connection (`label`, `apiKey`)                                                     |
| `aiGateway.connection.rename`     | client→server | yes | Rename a connection                                                                      |
| `aiGateway.connection.replaceKey` | client→server | yes | Replace a connection key and clear its key check                                         |
| `aiGateway.connection.setEnabled` | client→server | yes | Enable or disable a connection                                                           |
| `aiGateway.connection.delete`     | client→server | yes | Delete a connection, clean precedence, and clear its key check                           |
| `aiGateway.connection.checkKey`   | client→server | yes | Check one saved connection key (`id`), ack `KeyCheckEntryView` or `null`                 |
| `aiGateway.precedence.set`        | client→server | yes | Save ordered connection IDs for one base model                                           |
| `aiGateway.gatewayStatus`         | server→client | no  | Gateway lifecycle status push                                                            |
| `aiGateway.connectionStatus`      | server→client | no  | Connection health or cooldown push                                                       |
| `aiGateway.configChanged`         | server→client | no  | Config mutation push                                                                     |
| `aiGateway.failover`              | server→client | no  | Bounded failover event push                                                              |
| `aiGateway.traffic`               | server→client | no  | Completed request push `{ summary, entry }`                                              |
| `aiGateway.keyRotation`           | server→client | no  | Key rotation push `{ total, event }`                                                     |
| `aiGateway.keyCheck`              | server→client | no  | Key check push `{ connectionId, check }` (`null` clears)                                 |

## AI Gateway proxy

The daemon also owns a separate `node:http` proxy on `127.0.0.1:<ephemeral>` (override with `CHATROOM_AI_GATEWAY_PORT` for proof/tests only). It is not the local web server and does not accept the local web token:

- **Authentication:** the proxy port is loopback-only and unauthenticated for the POC. Any local process can call configured gateway models. A stale `x-chatroom-gateway-token` header is ignored and stripped before upstream forwarding. The local web token remains required for local web routes and Socket.IO.
- **Config:** `~/.chatroom/daemon/<machineId>/ai-gateway/config.json` (file mode `0600`, directory `0700`). Holds connections with raw keys locally and per-model connection precedence. Only masked previews return over Socket.IO.
- **Default-off activation:** the gateway is disabled when stored config has zero connections and enabled when any connection exists (enabled or disabled). Stored config version `1` has no enable flag; existing configs with connections start enabled with no migration. Saving the first connection activates routing live, and deleting the last connection clears routing live. The `enabled` snapshot field reflects saved connections.
- **Provider paths:** `chatroom-local-ai-gateway/<model>` routes through the gateway with precedence, session pinning, cooldowns, and failover. `opencode-go/<model>` stays direct to upstream and is never rewritten to the gateway. While the gateway is disabled, stopped, or not ready, gateway-prefixed entries are hidden from harness listings (including stale entries from already-spawned processes), and a saved gateway selection fails clearly and never falls back to `opencode-go`. While the gateway is ready and disabled, the error states that no connection is configured and names the model.
- **Disabled proxy:** while disabled, every proxy request returns `503` with `error.type = "gateway_disabled"` before route or body handling, makes zero upstream requests, and records no traffic entry.
- **Unconfigured gateway models:** while enabled, a `chatroom-local-ai-gateway/<model>` request with no enabled connection returns `400` with `error.type = "gateway_unconfigured_model"` naming the model and the AI Gateway app, with zero upstream requests. No pass-through occurs. Wire ids with another provider prefix return `400` `gateway_provider_mismatch`.
- **Generated Pi models:** `~/.chatroom/daemon/<machineId>/ai-gateway/pi-models.json` (file mode `0600`). The runtime writes this daemon-managed file at start even while disabled, as a dormant candidate file. Copies user providers, leaves `providers["opencode-go"]` untouched, declares `providers["chatroom-local-ai-gateway"]` from bundled definitions, and never edits `~/.pi/agent/models.json`. While disabled, active routing is absent, so Pi reads only the user models file and does not consume the dormant gateway declaration.
- **Lifecycle:** starts with the daemon in `startDaemon`; the runtime owns active routing and availability publication. A startup failure records an error state, clears active routing and availability, and does not stop the daemon, the local web UI, direct `opencode-go` traffic, or agent spawning. The gateway stops before the local web server and persistence close.
- **Traffic observability:** `aiGateway.snapshot` includes `traffic` with four current-daemon-run counters (`total`, `firstAttemptSuccess`, `failoverSuccess`, `failed`) and a newest-first `recent` list bounded to 100 entries. Counters and entries are volatile and in-memory only; they reset on daemon restart (and start/stop) and never write to SQLite or config. They persist across disable and re-enable within one daemon run. Each valid enabled request records one metadata-only entry (`id`, `at`, base `model`, optional hashed `sessionKey`, `outcome`, ordered `attempts`, optional `failureKind`, optional `httpStatus`, `latencyMs`) and emits one `aiGateway.traffic` push with `{ summary, entry }`. Disabled `503`, invalid routes or methods, oversized bodies, body read errors, and invalid-model `400` errors are not recorded. Entries and pushes never include keys, tokens, authorization headers, prompts, request or response bodies, other headers, or raw session ids.
- **Rate-limit rotation:** a `rate_limit` or `quota` failure moves the connection to the bottom of the requested base model's stored precedence in config version `1` with no schema change or migration. The same inbound request retries the next eligible enabled connection immediately; each eligible connection is tried once per request, cooling connections stay skipped, and abort stops retry. Bumps persist across restarts; cooldown expiry, success, and key replacement do not auto-promote, and manual precedence edits override until the next failure bump. Healthy session pins stay sticky. Auth, overload, and network failures keep existing retry/status behavior without bumping or recording rotations.
- **Rotation observability:** `aiGateway.snapshot` includes `keyRotations` (`{ total, recent }`, newest-first list capped at 100) and `aiGateway.keyRotation` pushes `{ total, event }`. One metadata-only event is recorded per rate-limit or quota failure with time, base model, optional hashed session label, connection ID/label, failure kind (`rate_limit` or `quota`), optional retry target ID/label, and outcome (`success`, `failure`, or `no_next`), including when the connection is already last or a pending target fails or aborts. Rotation state is volatile for the current daemon run and resets on start/stop/restart. It never includes keys, tokens, headers, prompts, request or response bodies, or raw session ids.
- **Key validation:** `aiGateway.connection.checkKey` checks one saved key, enabled or disabled, with `GET /v1/usage` on the existing upstream base URL using the saved key as Bearer. It sends no model completion request and consumes no model tokens. Default timeout is 5000 ms and the response body cap is 64 KiB. Results are `valid`, `invalid`, `rate_limited`, or `could_not_verify` with a sanitized reason, optional HTTP status, and last-checked time. Pending and final states appear in `keyChecks` and via `aiGateway.keyCheck` pushes; one check runs per connection at a time, and different connections run independently. Replacing a key or deleting a connection aborts and clears its check, discards stale completions with a `null` push, and start/stop clears all check state. Validation never changes precedence, enabled state, cooldowns, failure status, pins, traffic, failover events, or rotations, and never exposes key material.
- **Logs:** proxy logs contain method, normalized path, model, connection ID, outcome, status, latency, and failure kind only. Sanitized rotation log lines add model, connection ID, failure kind, outcome, and target ID. Logs never contain keys, tokens, prompt content, or raw response bodies.

## Canonical log viewer data path

The Logs module uses SQLite-backed `logs.history`, `logs.stream`, `logs.dimensions`, and `chatrooms.list` socket events. Harness output flows through `onLogLine` → `AgentProcessManager.logSink` → `createLogServer` → SQLite. The older `harness.stream` stack remains legacy and has no current producers feeding the log viewer.

Additional events: `logs.history` accepts `chatroomId`, `role`, and `harness` filters; `logs.dimensions` returns available dimension values; `chatrooms.list` returns owned chatrooms for filtering.

## Routes

| Method | Path                                   | Description                                               |
| ------ | -------------------------------------- | --------------------------------------------------------- |
| `GET`  | `/health`                              | `{ status: 'ok', service: 'v2-local-web' }`               |
| `GET`  | `/api/harness/history?harness=&limit=` | Historical `harness.stream` lines from `PersistenceStore` |
| `GET`  | `/events/harness-stream`               | SSE live stream (EventSource-compatible)                  |

## Authentication

Every local web request except static assets and `GET /health` needs the daemon's local web token. The separate AI Gateway proxy port is loopback-only and unauthenticated for the POC, as described above.

- **Token file:** `~/.chatroom/daemon/<machineId>/local-web.token` (file mode `0600`, directory
  `0700`). The daemon writes a fresh 32-byte token on every start (atomic write + rename), so a
  token from a previous daemon start no longer works. Only processes running as this user can read
  `~/.chatroom`.
- **Socket.IO:** every handshake must send the token in `auth`, i.e. `io({ auth: { token } })`.
  A missing or wrong token fails the connection with `LOCAL_WEB_UNAUTHORIZED`.
- **HTTP:** `/api/*` and `/events/*` require `Authorization: Bearer <token>`, or `?token=<token>`
  for `EventSource`, which cannot set headers. Without either they answer
  `401 { error: 'unauthorized' }`.
- **Open surface:** static assets and `GET /health` stay open so the SPA can load before it
  presents its token. They hold no secrets.
- **Getting the token:** the daemon prints the UI URL with the token in the fragment at startup —
  `Local web UI: http://127.0.0.1:<port>/#token=<token>`. The client stores it in
  `sessionStorage` and removes the fragment from the address bar. Host-side readers
  (`chatroom debug`, the `open-daemon-logs` action) read the token file above; `chatroom logs`
  reads the SQLite log database directly and does not use this server.

The token exists because any process that reaches host loopback can call this API. The daemon keeps
the token in a `0600` file that only this user's processes can read.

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
2. Historical rows from `infrastructure/persistence/`
