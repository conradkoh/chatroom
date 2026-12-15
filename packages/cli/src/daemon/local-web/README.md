# Local web (v2 daemon)

Localhost-only web UI embedded in the daemon process — **primary sink for full-granularity data**, especially harness stream output (stdout/stderr) that is console-only today.

## Belongs here

| Subfolder | Role                                                      |
| --------- | --------------------------------------------------------- |
| `server/` | HTTP server (`127.0.0.1` only) — REST, SSE, and Socket.IO |
| `client/` | React SPA — logs, event stream, and app surfaces          |

## Does not belong here

| Kind                 | Home instead      |
| -------------------- | ----------------- |
| Convex remote UI     | `apps/webapp/`    |
| Dev stack manager UI | `apps/local/`     |
| Domain orchestration | `domain/usecase/` |

## Architecture

- Binds to **`127.0.0.1` only** — never `0.0.0.0`
- Wired into `packages/cli/src/daemon/entry/start-daemon.ts`; the local web token rotates on every daemon start
- **Live stream:** SSE at `/events/harness-stream` via `stream-hub` fan-out, plus Socket.IO events
- **History:** `GET /api/harness/history` reads from `PersistenceStore.listHarnessStreamLines`
- Domain event for harness output: `OutboundEvent` type **`harness.stream`**

## AI Gateway boundary

- The gateway server slice lives in `packages/cli/src/daemon/ai-gateway/` and starts and stops with the daemon.
- The proxy binds to its own **`127.0.0.1` ephemeral port** and accepts loopback requests without a gateway token for the POC; management UI and Socket.IO still use the local web token.
- Management events use the existing local web token gate and Socket.IO handshake; see [`server/README.md`](server/README.md) for the event list and file permissions.
- The local web server receives the gateway runtime through its deps; the `aiGateway.*` Socket.IO events are available to the client for snapshots and push updates.
- In the local-web shell, `Cmd+Shift+P` on macOS and `Ctrl+Shift+P` elsewhere switches to the AI Gateway app (`?tab=ai-gateway`) from any local-web view. The webapp command palette shortcut is separate and unchanged.
- The AI Gateway page shows the `AI Gateway is off` empty state while zero connections are saved, enables live when the first connection is saved, returns to the disabled state live when the last connection is deleted, and hides traffic in loading, error, stopped, and disabled states. Enabled pages show current-daemon-run counters and a bounded 100-entry newest-first traffic list with metadata-only fields; see [`server/README.md`](server/README.md) and [`../ai-gateway/README.md`](../ai-gateway/README.md) for the traffic contract and redaction limits.

## Security

Localhost binding is a hard requirement. No remote exposure without an explicit future security review.

## Primary v1 feature target

Full harness log viewer with stdout/stderr streams, searchable history via persistence + live SSE.
