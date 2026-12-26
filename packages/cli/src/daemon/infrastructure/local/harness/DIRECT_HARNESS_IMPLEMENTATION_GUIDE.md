# Direct Harness Implementation Guide

This guide walks through adding a **new native SDK direct harness** end to end. That is the pattern used by `opencode-sdk`, `cursor-sdk`, and `pi-sdk` on the `feat/direct-harness-native-sdks` branch.

This guide covers only the direct-harness path: a `BoundHarness` / `DirectHarnessSession` pair that the daemon opens for a web-selected session. Adapters reuse SDK helpers under `services/` (for example `services/opencode-sdk/`). For the SDK service pattern those helpers follow, see [`./services/HARNESS_GUIDE.md`](./services/HARNESS_GUIDE.md).

---

## What you are building

A **direct harness** runs in-process inside the machine daemon. The web UI creates a Convex session row, the daemon opens a live SDK session, and the daemon streams assistant output back to Convex. The user chats without a per-role `get-next-task` loop.

| Layer                      | Responsibility                                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **`BoundHarness`**         | One long-lived process wrapper per `workspaceId:harnessName` — lists agents/models, spawns/resumes sessions |
| **`DirectHarnessSession`** | One conversation with the SDK — `prompt()`, `onEvent()`, `close()`                                          |
| **Chunk extractor**        | Maps SDK events → `{ content, messageId, partType }` for the output journal                                 |
| **Registry**               | Factory + install detection + extractor dispatch                                                            |
| **Daemon subscribers**     | Generic — session open, prompt delivery, idle finalization, capabilities publish                            |
| **Convex + webapp**        | Session rows, capabilities snapshot, selector UI                                                            |

You implement the harness package and wire it into the registry and domain catalog. The daemon loop (`startDirectHarnessSubscriptions`) usually needs **no changes** if your harness honors the contracts below.

---

## Architecture

```mermaid
flowchart TB
  subgraph web [Webapp]
    UI[DirectHarnessView / SessionComposer]
    UI -->|create session| ConvexWeb[web.directHarness.sessions.create]
    UI -->|send message| ConvexMsg[web.directHarness.messages.send]
  end

  subgraph convex [Convex]
    Row[chatroom_harnessSessions]
    Queue[pending messages + commands]
    Caps[machine capabilities]
  end

  subgraph daemon [Machine daemon]
    SS[session-subscriber]
    PS[prompt-subscriber]
    CS[command-subscriber]
    HLM[HarnessLifecycleManager]
    BH[BoundHarness instance]
    DS[DirectHarnessSession]
  end

  ConvexWeb --> Row
  ConvexMsg --> Queue
  SS -->|listPendingSessions| Row
  SS -->|newSession| BH
  BH --> DS
  PS -->|resumeSession + prompt| DS
  DS -->|onEvent chunks| Journal[BufferedJournal]
  Journal --> ConvexOut[daemon.directHarness.messages]
  CS -->|refreshCapabilities| BH
  CS -->|closeSession| DS
  HLM -->|getOrStart| BH
  BH --> Caps
```

**Session lifecycle (happy path)**

1. User sends first message → `sessions.create` inserts row (`status: pending`).
2. `session-subscriber` sees pending row → `lifecycleManager.getOrStart` → `harness.newSession()` → wires `onEvent` → `associateHarnessSessionId` (stores `opencodeSessionId` + `sessionTitle`).
3. `prompt-subscriber` delivers queued user messages via `handle.prompt()` or `resumeSession` + `prompt`.
4. Harness emits streaming events → chunk extractor → journal → Convex chunks.
5. Harness emits `session.idle` → `idle-handler` finalizes turn, dequeues next message.
6. User clicks stop → `closeSession` command → `closeHarnessSession` → journal flush + SDK close + `markClosed`.

---

## Core contracts

### `BoundHarness`

Defined in `packages/cli/src/daemon/domain/entities/bound-harness.ts`.

| Method                     | Purpose                                                                    |
| -------------------------- | -------------------------------------------------------------------------- |
| `type` / `displayName`     | Stable id (e.g. `pi-sdk`) and UI label                                     |
| `listAgents()`             | Agents for the harness selector (`mode`: `primary` \| `all` \| `subagent`) |
| `listProviders()`          | Provider + model list for the model selector                               |
| `newSession(config)`       | Create a new SDK session                                                   |
| `resumeSession(id, opts?)` | Reattach to an existing SDK session id                                     |
| `fetchSessionTitle(id)`    | Optional pull for title refresh (OpenCode implements; others may stub)     |
| `isAlive()` / `close()`    | Process lifecycle                                                          |

`NewSessionConfig` fields: `title?`, `model?` (`provider/model`), `systemPrompt?`, `agent?`, `harnessSessionId?` (Convex row id for replication).

### `DirectHarnessSession`

Defined in `packages/cli/src/daemon/domain/entities/direct-harness-session.ts`.

| Method              | Purpose                                                            |
| ------------------- | ------------------------------------------------------------------ |
| `opencodeSessionId` | SDK session id (name is historical — all harnesses use this field) |
| `sessionTitle`      | Display title; optional `setTitle(title)` for live updates         |
| `prompt(input)`     | Send user turn (`agent`, `model?`, `parts[]`)                      |
| `onEvent(listener)` | Subscribe to normalized events (see below)                         |
| `close()`           | Abort/dispose SDK resources                                        |

### Events your session **must** emit

The daemon is harness-agnostic if you speak this protocol:

| Event type           | When                                 | Payload expectations                                     |
| -------------------- | ------------------------------------ | -------------------------------------------------------- |
| `message.part.delta` | Streaming text/reasoning token       | `{ messageID, delta, partType?: 'text' \| 'reasoning' }` |
| `session.idle`       | Turn complete, ready for next prompt | `{}` (required for turn finalization + queue drain)      |
| `session.updated`    | Optional — title changed             | `{ info: { title?: string } }` (OpenCode only today)     |

**Chunk extraction:** Implement `createYourHarnessChunkExtractor()` or reuse `createStandardSdkChunkExtractor()` from `shared-chunk-extractor.ts` when you already emit `message.part.delta` in the standard shape.

**Idle semantics:** After every successful `prompt()` resolution, emit `session.idle`. The idle handler flushes the journal, marks the assistant turn complete in Convex, and sends the next queued user message.

---

## Reference implementations

Use these as templates — simplest first:

| Harness          | Folder          | Process model                                | Complexity                      |
| ---------------- | --------------- | -------------------------------------------- | ------------------------------- |
| **pi-sdk**       | `pi-sdk/`       | In-process `@earendil-works/pi-coding-agent` | Low — good first read           |
| **cursor-sdk**   | `cursor-sdk/`   | In-process `@cursor/sdk` `Agent`             | Medium                          |
| **opencode-sdk** | `opencode-sdk/` | Child `opencode serve` + HTTP/SSE fan-out    | High — multi-session SSE router |
| **deepseek-sdk** | `deepseek-sdk/` | Child `dsh --profile sdk` + stdio JSON-RPC   | Medium — child-process protocol |

### Typical file layout

```
my-sdk/
  index.ts              # barrel: startMySdkHarness, createMySdkChunkExtractor
  my-harness.ts         # class implements BoundHarness + factory startMySdkHarness
  my-session.ts         # class implements DirectHarnessSession
  event-extractor.ts    # maps events → ExtractedChunk (often delegates to shared)
  my-harness.test.ts    # unit tests (mock SDK)
  my-harness.integration.test.ts  # optional; requires API keys / binary
```

### `my-harness.ts` checklist

- [ ] `readonly type = 'my-sdk'` and `displayName`
- [ ] `constructor(cwd)` — store working directory from `StartBoundHarnessConfig.workingDir`
- [ ] `private sessions = new Map<string, MySdkSession>()` — track open sessions
- [ ] `listAgents()` — return at least one `primary` agent (or multiple if the SDK supports roles)
- [ ] `listProviders()` — introspect SDK model list; shape: `{ providerID, name, models: [{ modelID, name }] }`
- [ ] `newSession(config)` — create SDK handle, wrap in `MySdkSession`, register in map
- [ ] `resumeSession(id)` — return cached session or reconnect via SDK API
- [ ] `fetchSessionTitle(id)` — return title string or `undefined` if unsupported
- [ ] `close()` — close all sessions, tear down SDK resources, idempotent

### `my-session.ts` checklist

- [ ] Implement `DirectHarnessSession`
- [ ] `prompt()`: map `input.parts` to SDK send API; subscribe to streaming callbacks
- [ ] Translate SDK stream → `message.part.delta` events with a stable `messageId` (use `randomUUID()` per turn if the SDK has no message id)
- [ ] On turn completion → emit `session.idle`
- [ ] `onEvent()`: register listeners; start consumer on first subscription (see `opencode-session.ts` for buffering pattern if events can arrive before listeners attach)
- [ ] `close()`: idempotent; call SDK abort/close; invoke `onClose` callback so harness removes session from map

### SDK loader pattern

Both `cursor-sdk` and `pi-sdk` use lazy dynamic import with a module-level cache:

```typescript
let _sdkCache: LoadedSdk | undefined;

async function loadSdk(): Promise<LoadedSdk> {
  if (_sdkCache) return _sdkCache;
  _sdkCache = await importBundledMySdk();
  return _sdkCache;
}
```

Place bundled import helpers under `packages/cli/src/daemon/infrastructure/local/harness/services/<name>-sdk/` if you need optional dependency isolation (follow `cursor-sdk-package.ts` / `pi-sdk-package.ts`).

### Environment / install detection

Add a function in `registry.ts`:

```typescript
async function isMySdkInstalled(): Promise<boolean> {
  // e.g. check env var, try loadSdk(), or shell out to a binary
}
```

Register in `listInstalledNativeDirectHarnesses()` so the harness only appears when usable.

---

## Wiring checklist (end to end)

Work through this list in order. Each step has a concrete file path.

### 1. Domain — harness id union

| File                                                       | Change                              |
| ---------------------------------------------------------- | ----------------------------------- |
| `services/backend/src/domain/entities/agent.ts`            | Add `'my-sdk'` to `AGENT_HARNESSES` |
| `packages/cli/src/daemon/domain/entities/bound-harness.ts` | Add to `NativeDirectHarnessName`    |

### 2. Domain — capabilities config

Create `services/backend/src/domain/entities/harness/my-sdk.config.ts`:

```typescript
import type { HarnessCapabilities } from './types';

export const mySdkCapabilities: HarnessCapabilities = {
  lifecycle: {
    turnCompleted: true,
    outputActivity: true,
    processExited: true,
  },
  wireEvents: ['sdk.my.session.event'], // document your wire kinds
};
```

Register in `services/backend/src/domain/entities/harness/types.ts` → `HARNESS_CAPABILITIES`.

Update `types.test.ts` expectations for `isNativeHarness`.

### 3. CLI registry

| File                                                                                  | Change                                                                                                                  |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `packages/cli/src/daemon/infrastructure/local/harness/adapters/my-sdk/`               | Implement harness (see above)                                                                                           |
| `packages/cli/src/daemon/infrastructure/local/harness/bound-harness-registry.ts`      | Add to `NATIVE_DIRECT_HARNESS_NAMES`, `startBoundHarness`, `createChunkExtractor`, `listInstalledNativeDirectHarnesses` |
| `packages/cli/src/daemon/infrastructure/local/harness/bound-harness-registry.test.ts` | Assert new name in `NATIVE_DIRECT_HARNESS_NAMES`                                                                        |

### 4. Webapp catalog

| File                                                                         | Change                                  |
| ---------------------------------------------------------------------------- | --------------------------------------- |
| `apps/webapp/src/modules/chatroom/types/machine.ts`                          | Add `HARNESS_DISPLAY_NAMES['my-sdk']`   |
| `apps/webapp/src/modules/chatroom/direct-harness/utils/harness-selection.ts` | Add to `NATIVE_SDK_HARNESS_NAMES` array |

The selector merges daemon-reported capabilities with this static catalog when capabilities are still loading.

### 5. Daemon (usually no edits)

Confirm behavior via contracts — these files are harness-agnostic:

- `packages/cli/src/daemon/entry/shared-harness/open-pending-session.ts` — `newSession`, event wiring, title sync on `session.updated`
- `packages/cli/src/daemon/entry/agentic-query/prompt-drain.ts` — `resumeSession` + `prompt` on queued messages
- `packages/cli/src/daemon/entry/shared-harness/idle-handler.ts` — requires `session.idle`
- `packages/cli/src/daemon/entry/shared-harness/get-or-create-bound-harness.ts` — auto-start on demand
- `packages/cli/src/daemon/domain/usecase/resume-harness-session.ts` — resume after daemon restart
- `packages/cli/src/daemon/infrastructure/local/harness/registry.ts` — registers `RemoteAgentService` instances

`createChunkExtractor(harness.type)` is called from `session-subscriber` — your registry entry must return a working extractor.

### 6. Convex schema

No harness-specific tables. Sessions use `chatroom_harnessSessions` with `opencode.harnessName` storing your `type` string. Commands (`closeSession`, `refreshCapabilities`, etc.) are generic.

Ensure `requireDirectHarnessWorkers()` guards remain (feature flag in `services/backend/config/featureFlags.ts`).

### 7. Main-room surfaces

Decide if the harness runs as a main-room agent or direct-harness only. For direct-harness only, add it to `MAIN_ROOM_EXCLUDED_HARNESSES` in `services/backend/src/domain/entities/agent.ts`. The table below applies to direct-harness-only harnesses.

| File                                                                       | Change                                                                                                                                                   |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/backend/src/domain/usecase/agent/get-agent-model-options.ts`     | Confirm `filterMainRoomHarnesses` removes the harness from `harnesses` and `filterDirectHarnessOnlyHarnesses` returns it in `directHarnessOnlyHarnesses` |
| `services/backend/src/domain/usecase/agent/get-agent-config-for-start.ts`  | Confirm `filterMainRoomHarnesses` removes the harness from `availableHarnesses`                                                                          |
| `packages/cli/src/commands/agent/index.ts`                                 | Confirm `listAgentModels` prints the `directHarnessOnlyInstalledNotice` sentence for `directHarnessOnlyHarnesses`                                        |
| `apps/webapp/tests/e2e/specs/downstream/deepseek-harness-surfaces.spec.ts` | Add surface assertions for the harness                                                                                                                   |

A main-room surface that receives a machine report of an excluded harness must call `directHarnessOnlyInstalledNotice` from `services/backend/src/domain/entities/agent.ts` and print the returned sentence. Do not write the sentence by hand in a surface. The webapp setup and switch-workspace steps, and the agent controls, must exclude the harness and show this notice. For example, DeepSeek (SDK) gets: DeepSeek (SDK) is installed on this machine and is available for direct-harness sessions only.

---

## Testing

### Unit tests (required)

| File                                 | Covers                                                                 |
| ------------------------------------ | ---------------------------------------------------------------------- |
| `my-harness.test.ts`                 | `listAgents`, `newSession`, `resumeSession`, `close`, install guard    |
| `my-session.test.ts` or harness test | `prompt` emits deltas + `session.idle`, `close` idempotent             |
| `event-extractor.test.ts`            | If custom extractor logic (see `opencode-sdk/event-extractor.test.ts`) |
| `registry.test.ts`                   | Name registered                                                        |

Mock the SDK — follow `cursor-harness.test.ts` / `pi-harness.test.ts` patterns.

### Integration tests (recommended)

`my-harness.integration.test.ts` — skip in CI without credentials:

```typescript
const HAS_CREDENTIALS = Boolean(process.env.MY_SDK_API_KEY);
describe.skipIf(!HAS_CREDENTIALS)('MySdkHarness integration', () => { ... });
```

Verify: `newSession` → `prompt` → receive chunks → `session.idle` → `close`.

### Backend integration

If you add new Convex surface area (unlikely for a standard harness), add tests under `services/backend/tests/integration/direct-harness-*.spec.ts`. Existing session/message/command tests apply to all native harnesses.

### Manual smoke test

1. `chatroom machine daemon-start` with `directHarnessWorkers` enabled.
2. Open Direct Harness in webapp, select your harness.
3. Create session, send message, confirm streaming + turn completion.
4. Stop session (square button) — status → closed.
5. Stop daemon — sessions must transition to closed (graceful shutdown path).

---

## UI behaviors (no harness code required)

Once the harness capabilities publish succeeds:

- Harness appears in `HarnessHarnessSelect`
- Agents/models populate from `refreshCapabilities` (daemon calls your `listAgents` / `listProviders`)
- Single-role harnesses show agent label **"default"** (`display-agent-role.ts`)
- User can **rename** session title (`web.directHarness.sessions.renameSession`) — Convex only, no SDK sync
- **Refresh title** button calls OpenCode `fetchSessionTitle` — implement meaningfully only if your SDK exposes titles

---

## Direct-harness-only harnesses

A harness that runs direct-harness sessions only is listed in `MAIN_ROOM_EXCLUDED_HARNESSES` in `services/backend/src/domain/entities/agent.ts`. Main-room surfaces call `isMainRoomHarness` or `filterMainRoomHarnesses` from that module. A main-room surface that receives a machine report of an excluded harness must name it and print this sentence: DeepSeek (SDK) is installed on this machine and is available for direct-harness sessions only. Its `RemoteAgentService` defines `spawn()` and `resumeTurn()` to throw `DIRECT_HARNESS_ONLY_REFUSAL`, so a persisted or directly configured main-room start or turn resume refuses before any child process starts. Keep the harness in `AGENT_HARNESSES`, the machine report, `chatroom harness status`, the direct-harness selector, and the workspace and agentic-query controls.

## Design notes from production harnesses

### deepseek-sdk

- One child `dsh --profile sdk` process per open session, spoken to over newline-delimited JSON-RPC 2.0 (`services/deepseek-sdk/deepseek-rpc-client.ts`).
- The harness resolves a PATH launcher pinned to `0.3.0-rc.4`, gives the child a daemon-managed `DSH_HOME` at mode `0700`, and passes `--patch <path>` only for a gateway route while active routing exists.
- Maps `assistant/message` text and reasoning blocks to `message.part.delta` and a successful `turn/end` plus `session.status: 'idle'` to `session.idle`.
- Direct-harness only: `DeepseekSdkAgentService.spawn()` and `resumeTurn()` throw `DIRECT_HARNESS_ONLY_REFUSAL` before any child process starts. The harness is listed in `MAIN_ROOM_EXCLUDED_HARNESSES` and filtered from main-room surfaces with `filterMainRoomHarnesses`; the machine report, `chatroom harness status`, the direct-harness selector, and the workspace and agentic-query controls keep it.

### opencode-sdk

- Spawns `opencode serve`, fans SSE events to per-session buffers (`opencode-harness.ts` + `sse-event-buffer.ts`).
- Stateful chunk extractor maps `message.part.updated` + `message.part.delta` (see `event-extractor.ts`).
- `session.updated` syncs auto-generated titles to Convex.
- `fetchSessionTitle` uses `client.session.get`.

### cursor-sdk

- `Agent.create` / `Agent.resume`; maps `assistant` + `thinking` SDK messages to deltas.
- Single `builder` agent; models from `Cursor.models.list`.
- `sessionTitle` from `config.title` only; `fetchSessionTitle` stub.

### pi-sdk

- `createAgentSession` from `@earendil-works/pi-coding-agent`.
- Maps `message_update` text/thinking deltas to standard events.
- Resume loads session file via `SessionManager.list` / `open`.
- `fetchSessionTitle` stub; resume uses `match.name` for title.

---

## Common pitfalls

| Symptom                      | Likely cause                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------- |
| Session stuck `pending`      | `associateHarnessSessionId` failed — check daemon logs in `session-subscriber`                       |
| No streaming in UI           | Extractor returns `null` — verify event types and `messageID` on deltas                              |
| Turn never completes         | Missing `session.idle` after `prompt()`                                                              |
| Duplicate sessions on resume | `resumeSession` must return existing in-memory session when already open                             |
| Harness not in selector      | Not in `listInstalledNativeDirectHarnesses()` or capabilities refresh failed                         |
| Model selector empty         | `listProviders()` returned `[]` — check env vars / SDK auth                                          |
| Title shows agent name       | `sessionTitle` empty and `displaySessionTitle` falls back — user can rename, or implement title sync |

---

## Minimal diff summary

For a harness named `my-sdk`, expect to touch:

```
packages/cli/src/daemon/infrastructure/local/harness/adapters/my-sdk/   (new, ~4–6 files)
packages/cli/src/daemon/infrastructure/local/harness/bound-harness-registry.ts
packages/cli/src/daemon/infrastructure/local/harness/bound-harness-registry.test.ts
packages/cli/src/daemon/domain/entities/bound-harness.ts
services/backend/src/domain/entities/agent.ts
services/backend/src/domain/entities/harness/my-sdk.config.ts
services/backend/src/domain/entities/harness/types.ts
services/backend/src/domain/entities/harness/types.test.ts
apps/webapp/src/modules/chatroom/types/machine.ts
apps/webapp/src/modules/chatroom/direct-harness/utils/harness-selection.ts
```

Optional: SDK package helpers under `packages/cli/src/daemon/infrastructure/local/harness/services/my-sdk/`.

---

## Related docs

- SDK service pattern and `services/` helpers: [`./services/HARNESS_GUIDE.md`](./services/HARNESS_GUIDE.md)
- Domain `BoundHarness` API: `packages/cli/src/daemon/domain/entities/bound-harness.ts`
- Direct-harness subscribers: `packages/cli/src/daemon/entry/shared-harness/` and `packages/cli/src/daemon/entry/agentic-query/`
