# AI Gateway (daemon module)

Local loopback proxy and connection router for the `opencode-go` provider. The daemon starts it with `startDaemon` and stops it before the local web server.

## Belongs here

| Subfolder  | Role                                                                                |
| ---------- | ----------------------------------------------------------------------------------- |
| `config/`  | Config file store, owner-only file writes, Zod schemas, token rotation, port lookup |
| `runtime/` | Loopback HTTP proxy, protocol mapping, failure classification, cooldowns, routing   |
| `harness/` | OpenCode child-env routing and generated Pi models file                             |
| `socket/`  | Token-gated `aiGateway.*` Socket.IO handlers and Zod input validation               |

## Does not belong here

| Kind                                                        | Home instead                       |
| ----------------------------------------------------------- | ---------------------------------- |
| Local web server transport and static assets                | `../local-web/server/`             |
| Harness spawn and SDK session code                          | `../infrastructure/local/harness/` |
| Daemon composition and shutdown ordering                    | `../entry/start-daemon.ts`         |
| User config edits (`~/.config/opencode/*`, `~/.pi/agent/*`) | Forbidden; never mutate them       |

## Entry

`index.ts` is the public slice entry. It exports the runtime factory, shared types, socket handler registration, OpenCode env helpers (`applyActiveOpencodeGatewayEnv`, `withOpencodeGatewayEnv`), the Pi runtime options helper (`getActivePiModelRuntimeOptions`), and active routing accessors (`setActiveAiGatewayRouting`, `getActiveAiGatewayRouting`).

## Boundaries

- `opencode-go` only. There is no cross-model fallback, remote sync, SQLite, keychain, or persisted failover history.
- Raw connection keys live only in `config.json`. Connection views, snapshots, HTTP errors, failover events, and logs expose masked keys or labels only.
- `config.json`, `ai-gateway.token`, and `pi-models.json` live under `~/.chatroom/daemon/<machineId>/` with file mode `0600` and directory mode `0700`.
- The proxy binds to `127.0.0.1` only and requires `x-chatroom-gateway-token` on every request.
- Startup failure records a sanitized error state. It does not stop the daemon, local web UI, or agent spawn.
- Session pins, connection health, cooldowns, and the 100-entry failover ring are volatile for one daemon run.

## Tests

Focused suites sit next to each source file as `*.test.ts`. Run them with:

```bash
pnpm --filter chatroom-cli exec vitest run src/daemon/ai-gateway
```
