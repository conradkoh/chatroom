# AI Gateway (daemon module)

Local loopback proxy and connection router for the `chatroom-local-ai-gateway` provider. The daemon starts it with `startDaemon` and stops it before the local web server.

## Provider paths

- `chatroom-local-ai-gateway/<model>` routes through the local gateway with configured connections, precedence, session affinity, cooldowns, and failover. Variant tags stay `chatroom-local-ai-gateway/<model>[variant=...]` for `opencode-sdk` and `chatroom-local-ai-gateway/<model>[thinking=...]` for `pi-sdk`.
- `opencode-go/<model>` stays direct to upstream with the caller's existing OpenCode and Pi configuration. The child OpenCode env and generated Pi models file never rewrite `providers["opencode-go"]`.
- Both harness listings show `opencode-go` and `chatroom-local-ai-gateway` models while the gateway is ready. `opencode-sdk` listings also require a non-empty OpenCode catalog: when that catalog is unavailable, gateway entries are omitted from OpenCode listings and a saved OpenCode gateway selection fails before spawn or session creation with the catalog-unavailable error. `pi-sdk` uses bundled definitions, so its gateway listings stay available while the gateway is ready even when only the OpenCode catalog is missing. When the gateway is stopped or failed (including unavailable Pi definitions), gateway entries are omitted from both listings and a saved gateway selection fails before spawn or session creation with a clear error naming the AI Gateway. It never falls back to `opencode-go`.
- A `chatroom-local-ai-gateway/<model>` request with no enabled connection returns `400` with `error.type = "gateway_unconfigured_model"`, names the model and the AI Gateway app, and sends zero upstream requests. The gateway does not pass through unconfigured requests.
- A wire model with another provider prefix returns `400` with `error.type = "gateway_provider_mismatch"`. Bare base model ids and gateway-prefixed ids are accepted and resolved to the base model id.
- Precedence stays keyed by base model id (for example `deepseek-v4.1-flash`) in stored config version `1`. The AI Gateway read model carries `baseModel` and `model` (`chatroom-local-ai-gateway/<baseModel>`). Existing saved precedence loads with no migration.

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

`index.ts` is the public slice entry. It exports the runtime factory, shared types (including `GATEWAY_PROVIDER_ID`), socket handler registration, the OpenCode env helper (`applyActiveOpencodeGatewayEnv`), the Pi runtime options helper (`getActivePiModelRuntimeOptions`), the saved-selection pre-check (`assertGatewayModelSelection`), and active routing accessors (`setActiveAIGatewayRouting`, `getActiveAIGatewayRouting`, `getActiveAIGatewayOpencodeModels`).

## Boundaries

- Only the `chatroom-local-ai-gateway` provider routes through the gateway. There is no cross-model fallback, pass-through upstream access, remote sync, SQLite, keychain, or persisted failover history.
- Provider definitions are immutable for one daemon run. Configuration changes affect precedence and pins, not model definitions.
- Raw connection keys live only in `config.json`. Connection views, snapshots, HTTP errors, failover events, and logs expose masked keys or labels only.
- `config.json` (`~/.chatroom/daemon/<machineId>/ai-gateway/config.json`) and `pi-models.json` (`~/.chatroom/daemon/<machineId>/ai-gateway/pi-models.json`) use file mode `0600` and directory mode `0700`. The generated Pi models file preserves user providers and declares `providers["chatroom-local-ai-gateway"]`; it never writes `~/.pi/agent/models.json`.
- The proxy binds to `127.0.0.1` only and accepts loopback requests without a gateway token for this POC. Local web management routes and Socket.IO still require the local web token. A stale `x-chatroom-gateway-token` header is ignored and stripped before upstream forwarding.
- Startup failure records a sanitized error state. It does not stop the daemon, local web UI, direct `opencode-go` path, or agent spawn.
- Session pins, connection health, cooldowns, and the 100-entry failover ring are volatile for one daemon run.

## Tests

Focused suites sit next to each source file as `*.test.ts`. Run them with:

```bash
pnpm --filter chatroom-cli exec vitest run src/daemon/ai-gateway
```
