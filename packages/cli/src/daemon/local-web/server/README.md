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

Every request except static assets and `GET /health` needs the daemon's local web token.

- **Token file:** `~/.chatroom/daemon/<machineId>/local-web.token` (file mode `0600`, directory
  `0700`). The daemon writes a fresh 32-byte token on every start (atomic write + rename), so a
  token from a previous daemon start no longer works. `~/.chatroom` is never mounted into a
  breakout container, so a room cannot read it.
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

The token exists because a breakout container can reach host loopback as `host.docker.internal` on
macOS. A room never receives this port, this token or any `CHATROOM_LOCAL_WEB_*` environment key;
it gets its own single-route gateway instead (see `docs/features/breakout-rooms.md`).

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
