# Harness Implementation Guide

End-to-end steps for adding a new remote agent harness to the Chatroom CLI.

**Harness kind:** most harnesses are **SDK-based**: the runtime is a Node SDK (in-process API). `deepseek-sdk` runs a child `dsh --profile sdk` process over stdio JSON-RPC for main-room and direct-harness sessions. Current harnesses: `cursor-sdk`, `opencode-sdk`, `pi-sdk`, `claude-sdk`, `codex-sdk`, `antigravity-sdk`, `deepseek-sdk`.

Each harness implements the `RemoteAgentService` contract and registers in `init-registry.ts`.

## Required harness capabilities

A new harness must support both session modes:

- **Direct-harness sessions:** a web-selected session that uses a `BoundHarness` and `DirectHarnessSession` pair.
- **Main-room team sessions:** a chatroom role that uses the `RemoteAgentService` contract in this guide.

A harness that supports only one session mode is a bug. Do not add a direct-harness-only harness or a main-room-only harness.

A new harness must also integrate with the local AI Gateway when its SDK supports a custom base URL or provider declaration. The harness must show the gateway models in the model selector. See [Local AI Gateway integration](#local-ai-gateway-integration).

This guide covers the main-room half. Follow [`../DIRECT_HARNESS_IMPLEMENTATION_GUIDE.md`](../DIRECT_HARNESS_IMPLEMENTATION_GUIDE.md) for the direct-harness half.

## Local AI Gateway integration

The local AI Gateway routes requests through the saved connections in the AI Gateway app. A new harness must integrate with it when its SDK supports a custom base URL or provider declaration. The gateway models must appear in the model selector.

Use the shared mechanism in `packages/cli/src/daemon/infrastructure/local/harness/gateway-routing/`:

- `constants.ts` defines `GATEWAY_PROVIDER_ID` (`chatroom-local-ai-gateway`) and `GATEWAY_TOKEN_HEADER`.
- `active-routing.ts` holds the active routing state. `AIGatewayRuntime` in `packages/cli/src/daemon/ai-gateway/` is the only publisher. It publishes routing on start, config changes, and manual model refreshes. It clears routing on stop, start failure, or last deletion.
- Read active state with `getActiveAIGatewayRouting()`, `getActiveAIGatewayAvailability()`, and the per-harness model accessors. Do not call `setActiveAIGatewayRouting()` from harness code.
- `opencode-routing.ts`, `pi-routing.ts`, and `deepseek-routing.ts` are the current per-harness helpers. Each helper builds the provider declaration, child environment, or daemon-managed file, and loads model definitions.
- `live-model-catalog.ts` holds the shared pure readers for the live `opencode-go` catalog, used by `pi-routing.ts` and `deepseek-routing.ts`.
- `selection.ts` defines the `GatewayHarness` union and `assertGatewayModelSelection(model, harness)`. The check refuses a saved gateway selection before spawn when the gateway is disabled, not ready, or missing its model catalog. It never falls back to a direct provider.

Follow these steps for a new harness:

1. Add the harness id to the `GatewayHarness` union in `gateway-routing/selection.ts`.
2. Add a `<harness>-routing.ts` helper under `gateway-routing/` for the provider declaration, child env, or daemon-managed file.
3. Add the harness gateway model definitions to `active-routing.ts`. Extend `assertGatewayModelSelection()` to check the harness model catalog.
4. Include the `chatroom-local-ai-gateway` models in `listModels()` for the main-room `RemoteAgentService` and `listProviders()` for the direct-harness `BoundHarness`.
5. List the gateway models only while active routing exists. Omit them when the gateway is disabled or not ready.
6. Call `assertGatewayModelSelection(model, '<harness-id>')` in `spawn()`, `newSession()`, and `resumeSession()` before a child process or session starts. `resumeTurn()` reuses the model chosen at spawn and takes no model argument.
7. Keep the direct provider entries unchanged. Filter stale gateway entries from already-spawned processes.
8. Add tests for gateway listing, stale-entry filtering, and selection refusal.

### Gateway exception

Use an exception only when the SDK cannot accept a custom base URL or provider declaration. Record the exception in these places:

1. Leave the harness id out of `GatewayHarness` in `gateway-routing/selection.ts`.
2. Do not list `chatroom-local-ai-gateway` models for the harness.
3. State the SDK limitation in the harness section of `packages/cli/README.md`.
4. Add the limitation to the "Existing harness reference" table in section 7 of this guide.
5. Record the limitation and the reason in the harness design note under `memory/architecture/`.

Current gateway integrations are `opencode-sdk`, `pi-sdk`, and `deepseek-sdk`. `claude-sdk`, `cursor-sdk`, `codex-sdk`, and `antigravity-sdk` have no gateway integration today. These gaps are existing limitations. They are not acceptable for a new harness.

## Native integration

Harnesses use **native integration**: the chatroom daemon injects tasks directly into the harness session context instead of relying on a blocking `get-next-task` listen loop.

| Aspect               | Native integration harness                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| **Task delivery**    | Backend injects tasks into the in-process session when user messages or handoffs arrive          |
| **Session start**    | System prompt only — no `get-next-task` loop                                                     |
| **Status lifecycle** | `native:waiting` → WAITING; `native:task-injected` → ACKNOWLEDGED; first harness token → WORKING |

Agents without a harness (`agentType: 'custom'`) are not native. They keep the `get-next-task` loop (`commands/get-next-task`, prompts in `prompts/cli/`).

**Task injection:** Native SDK harnesses use `resumeTurn` only when the daemon injects user work — not for turn-end auto-resume.

**Current native harnesses:** `cursor-sdk`, `opencode-sdk`, `pi-sdk`, `claude-sdk`, `codex-sdk`, `antigravity-sdk`, `deepseek-sdk`.

`deepseek-sdk` serves main-room agents and direct-harness sessions with the same `DeepseekSdkHarness` and `DeepseekSdkSession` runtime. A main-room `spawn()` starts one `dsh --profile sdk` child per open session with the role persona patch, and `stop()` sends protocol `shutdown` before single-PID signals. The role prompt applies through the `sdk` profile patch: one `system-prompt` row clears the default `personaPrefix`, and one inserted plugin row adds an `interpolate: false` section named `deployment:persona-prefix`. The harness reports one `dedicated_system` observation from the first `system/message` event that proves the prompt; a spawned or resumed launch with no live event reports nothing. `resumeTurn()` sends task text through `session/prompt`, never `session/query`. Each committed `assistant/message` emits text and reasoning deltas, and each turn emits exactly one completion. Main-room children start in `workspace-write` with approval requests enabled, and the harness answers a widening `approval/request` with `allowed-once`. A `wantResume` start opens a fresh child and calls `session/resume` for the stored session id. Direct-harness sessions keep their current behavior.

**Turn-end policy:** Native harnesses idle in-process after each turn. The daemon emits `native:waiting` without calling `resumeTurn` when the agent has no active assigned work (`task.acknowledged` / `task.inProgress`). Task injection uses `resumeTurn` only when delivering user work.

**Participant heartbeat actions** (emitted by the daemon):

- **Native harnesses:** `native:waiting` → WAITING; `native:task-injected` when a task is injected → ACKNOWLEDGED (`task.acknowledged`)
- **All harnesses:** daemon-local turn progress calls `TaskService.handleAgentTurnProgress`, which records work evidence and starts the task in the durable task store; the task projection outbox publishes `in_progress` with `startedAt`, and the projection writer is the single Convex task-status writer. A discrepancy watcher repeats the intent when evidence stays fresh and the task stays `acknowledged` past the threshold.

Native SDK harnesses with a typed activity emitter report once per turn via `wireTokenActivityReporting`. Used by `AgentProcessManager` (multi-agent team roles only). The enhancer daemon is a one-off worker. It registers an ephemeral `enhancer` participant when `claimForSpawn` starts the job. Then task `pending → in_progress` happens through the same task lifecycle use cases as team agents. Team agents do **not** need to run `task read` to mark work as in progress — producing harness output is the signal.

`task read` remains available as an optional recovery command (e.g. backlog attachments not shown in delivery).

**Daemon task injection** (`packages/cli/src/commands/machine/daemon-start/`):

**Delivery pipeline (native SDK harnesses):**

| Stage              | Responsibility                                                                                                                          | Log prefix                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| **Trigger/source** | Task/operational signals, lifecycle events, restart completion, bootstrap, or safety timer; the source is recorded on the decision line | `[NativeDelivery:decision]`  |
| **Execution**      | Process start/recovery or serialized task injection                                                                                     | `[NativeDelivery:execution]` |

Eligibility is gated by local `slot.nativeTurnPhase === 'idle'` (not backend participant snapshots). The periodic timer remains a bounded safety trigger for daemon restart or missed events. It uses the same role-scoped decision and execution path as every event-driven trigger.

Injection wiring:

1. `delivery-decision.ts` — pure role-scoped delivery decisions
2. `native-task-injector.ts` — task-service wiring: `claimTask` → `getTaskDeliveryPrompt` → `resumeTurnForSlot` → `participants.join` (`native:task-injected`)
3. `AgentProcessManager.emitNativeWaiting` — emits `native:waiting` after native spawn only; turn-end unlocks delivery via `agent_end` → nativeTurnPhase idle → coordinator, not via `lastSeenAction` predicates

Native harnesses use the
constructed native delivery service for explicit pending-task activation.

## Native multi-turn invariant

For harnesses that implement `resumeTurn`:

1. `resumeTurn(pid, prompt)` starts or queues **one** turn.
2. When that turn completes, emit `lifecycle.turn.completed` via `SpawnResult.onAgentEnd` **once**.
3. A later `resumeTurn` must enable a later `onAgentEnd` (no sticky process-lifetime latch).
4. `AgentProcessManager` is the sole post-end owner: `onAgentEnd` → `nativeTurnPhase = idle` → delivery coordinator. Do not unlock delivery from provider status inside the coordinator.

How current native SDKs satisfy (3):

- `cursor-sdk` / `pi-sdk` / `claude-sdk`: new per-turn run; `finish()` emits end.
- `opencode-sdk`: long-lived session event forwarder; `resumeTurn` calls private `armTurnEnd()` before prompting.
- `deepseek-sdk`: `resumeTurn` creates one per-turn completion; each settled `turn/end` completes it and emits `onAgentEnd` once. A later `resumeTurn` creates a new completion.

Do **not** add `armTurnEnd` to `RemoteAgentService`.

Regression coverage: unit tests titled `native multi-turn invariant: two resumeTurns each emit onAgentEnd` in `cursor-sdk` and `claude-sdk` agent-service tests. OpenCode is covered by `session-event-forwarder` multi-turn `armTurnEnd` tests.

## Builder delegation: always a fresh session

Builder role **always** starts a new session per delegation regardless of handoff body content. The planner→builder brief no longer carries a `## Session Augmentation` section. Non-builder roles (planner, enhancer, reviewer) continue to run in their existing session (`none` mode — `wantResume=true`).

Trio sets the task envelope sessionPolicy per handoff edge (see memory/architecture/trio-team-coordination.md); the daemon behaviour is unchanged.

| Role     | Resolved mode | Behavior                                      |
| -------- | ------------- | --------------------------------------------- |
| builder  | `new_session` | Fresh session; new-session preamble injected  |
| planner  | `none`        | Continue existing session (`wantResume=true`) |
| reviewer | `none`        | Continue existing session                     |
| enhancer | `none`        | Continue existing session                     |

| Mode          | Native harnesses (`cursor-sdk`, `opencode-sdk`, `claude-sdk`) |
| ------------- | ------------------------------------------------------------- |
| `new_session` | New session in-process; new-session preamble (not compaction) |
| `none`        | Continue prior session; plain task injection                  |

---

## 1. The `RemoteAgentService` contract

Defined in `remote-agent-service.ts`. Every harness must provide:

| Member                                   | Purpose                                                                           |
| ---------------------------------------- | --------------------------------------------------------------------------------- |
| `id`                                     | Stable identifier stored in DB/config (e.g. `'cursor-sdk'`)                       |
| `displayName`                            | Human label for the UI                                                            |
| `command`                                | CLI binary used for install detection (even SDK harnesses often gate on a binary) |
| `isInstalled()`                          | Async check — hide harness from picker when false                                 |
| `getVersion()`                           | Semver or null                                                                    |
| `listModels()`                           | Available model IDs                                                               |
| `spawn(options)`                         | Start a turn; return PID + lifecycle callbacks                                    |
| `stop(pid)`                              | SIGTERM → wait → SIGKILL (override when SDK cleanup is needed)                    |
| `isAlive(pid)`                           | Process still running?                                                            |
| `getTrackedProcesses()` / `untrack(pid)` | Registry for daemon idle detection                                                |

### `SpawnOptions` inputs

- `workingDir` — agent cwd
- `prompt` — non-empty user message (`SpawnPrompt`, validated upstream)
- `systemPrompt` — role/system instructions (always provided)
- `model?` — optional model override
- `context` — `{ machineId, chatroomId, role }` echoed on exit

### `SpawnResult` outputs

- `pid` — tracked by the daemon for stop/idle/restart
- `onExit(cb)` — fires when the harness turn ends
- `onOutput(cb)` — fires on new stdout/stderr activity (updates `lastOutputAt`)
- `onAgentEnd?(cb)` — optional; fires when the agent completes a turn (see capabilities)
- `onLogLine?(cb)` — formatted harness output for daemon and UI observability

`onLogLine` is an observability callback. Implementations must forward the same formatted lines written to stdout/stderr, including spawn and session errors. It is not used to classify or trigger automatic recovery.

### Lifecycle vs wire events

Canonical vocabulary lives in `services/backend/src/domain/entities/harness/lifecycle-events.ts` and per-harness `HarnessCapabilities` in `types.ts`.

| Layer                           | Meaning                                    | Examples                                                                         |
| ------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------- |
| **Lifecycle** (daemon boundary) | Stable semantics for `AgentProcessManager` | `lifecycle.turn.completed` → `onAgentEnd`, `lifecycle.process.exited` → `onExit` |
| **Wire** (harness-specific)     | Protocol/SDK signals before adaptation     | Cursor `sdk.cursor.run.completed`                                                |

Declare `lifecycle` and `wireEvents` in each `*.config.ts` under `services/backend/src/domain/entities/harness/`.

---

## 2. Shared base: `BaseCLIAgentService`

All current harnesses extend `base-cli-agent-service.ts`, which provides:

- DI for `execSync`, `spawn`, `kill` (testable without real processes)
- Process registry (`registerProcess`, `deleteProcess`, `getTrackedProcesses`)
- `checkInstalled(command)` / `checkVersion(command)` / `runListCommand(...)`
- Default `stop` / `isAlive` / `untrack` (SIGTERM process group → poll → SIGKILL)

**Subclass responsibilities:** implement `id`, `displayName`, `command`, `isInstalled`, `getVersion`, `listModels`, and `spawn`.

---

## 3. SDK-based harness pattern

Use when integration happens through a Node SDK.

Reference implementations: `cursor-sdk/` (in-process SDK + keeper PID), `opencode-sdk/` (spawn server + SDK client), `claude-sdk/` (Claude Agent SDK `query()` + keeper PID).

They extend `BaseCLIAgentService` for registry and default lifecycle helpers.

### 3.1 Lazy SDK loading (when native deps exist)

If the SDK pulls in native addons (e.g. `@cursor/sdk` → sqlite3), **do not top-level import**. Defer with a cached dynamic import:

```ts
let _sdkCache: typeof import('@cursor/sdk') | undefined;

async function loadSdk() {
  if (_sdkCache) return _sdkCache;
  _sdkCache = await import('@cursor/sdk');
  return _sdkCache;
}
```

Use type-only imports at the top (`import type { ... }`) so module load never crashes the daemon. Gate `isInstalled()` on a successful `loadSdk()` call.

See `cursor-sdk-agent-service.ts` and `claude-sdk-package.ts` (lazy load + `extractFromBunfs` for compiled CLI).

For `@anthropic-ai/claude-agent-sdk`, defer import via `importBundledClaudeSdk()` in `claude-sdk-package.ts` (same pin-check pattern as pi-sdk/cursor-sdk). Resolve the bundled Claude Code binary with `resolveClaudeCodeExecutable()` from the platform optional package (`@anthropic-ai/claude-agent-sdk-darwin-arm64`, etc.) and pass `pathToClaudeCodeExecutable` when auto-resolution fails. For `bun build --compile` single-file executables, use `extractFromBunfs()` from `@anthropic-ai/claude-agent-sdk/extract` per the [Agent SDK docs](https://code.claude.com/docs/en/agent-sdk/typescript).

### 3.2 Keeper process (PID compatibility)

The daemon tracks agents by OS PID. Pure in-process SDK work has no natural PID, so SDK harnesses spawn a lightweight **keeper** child:

```ts
const keeper = this.deps.spawn(process.execPath, ['-e', 'setInterval(()=>{},2147483647)'], {
  cwd: options.workingDir,
  stdio: 'ignore',
  detached: true,
});
const pid = keeper.pid!;
this.registerProcess(pid, context);
```

The real SDK session runs in an async IIFE; the keeper stays alive until the turn finishes, then is killed.

### 3.3 Async IIFE spawn pattern

`spawn` returns immediately with callbacks; SDK work runs in the background:

```ts
void (async () => {
  try {
    // Agent.create, agent.send, stream messages...
  } catch (err) {
    // log spawn-error to stderr
  } finally {
    agent.close();
    keeper.kill();
    finishExit(exitCode, exitSignal); // fire onExit callbacks, deleteProcess
  }
})();

return { pid, onExit, onOutput, onAgentEnd, onLogLine };
```

Collect callbacks in arrays (`exitCallbacks`, `outputCallbacks`, `logLineCallbacks`) and invoke them from the IIFE when events occur. Wire `onLogLine` for native SDK harnesses per the `onLogLine` contract in §1.

### 3.4 Stream adapter

Map SDK message types to the daemon log format. Example: `CursorSdkStreamAdapter` handles `SDKMessage` events, writes `[cursor-sdk:role@chatroom text]` lines, and forwards each formatted line to `onLogLine` when provided.

### 3.5 Override `stop`

SDK harnesses must clean up in-process state before killing the keeper:

```ts
override async stop(pid: number): Promise<void> {
  const session = this.sessions.get(pid);
  if (session) {
    session.aborted = true;
    await session.run?.cancel(); // if supported
    session.agent.close();
    this.sessions.delete(pid);
  }
  await super.stop(pid); // SIGTERM keeper process group
}
```

See `cursor-sdk-agent-service.ts` and `opencode-sdk-agent-service.ts` (session interrupt + forwarder stop).

### 3.6 Server + client variant (`opencode-sdk`)

Some SDKs expect a local server:

1. Spawn CLI server subprocess (`opencode serve`)
2. Parse listening URL from stdout (`waitForListeningUrl`)
3. Create SDK client pointed at that URL
4. Create session, send prompt, forward events via `SessionEventForwarder`
5. Track session metadata by PID for `stop()` to call `session.interrupt`

The spawned server PID is the tracked PID (no separate keeper needed).

---

## 4. Register the harness

1. Create `my-agent/index.ts` exporting the service class.
2. Add to `init-registry.ts`:

```ts
import { MyAgentService } from './my-agent/index.js';

export function initHarnessRegistry(): void {
  // ...
  registerHarness(new MyAgentService());
}
```

3. Export from `services/index.ts` if needed by tests or callers.
4. Update `init-registry.test.ts` — add your `id` to the expected sorted list.

Registry API (`registry.ts`): `registerHarness`, `getHarness`, `getAllHarnesses`.

---

## 5. Testing

### 5.1 SDK harness tests

Pattern (see `cursor-sdk-agent-service.test.ts`, `opencode-sdk-agent-service.test.ts`, `claude-sdk-agent-service.test.ts`):

```ts
vi.mock('@cursor/sdk', () => ({ Agent: { create: vi.fn() }, ... }));
```

- Mock the SDK module; stub `Agent.create`, `agent.send`, `run.stream`, `run.wait`.
- Mock `deps.spawn` to return a fake keeper child with a PID.
- Test `isInstalled` gates (API keys, SDK load failures).
- Test `stop` cancels run and closes agent.
- Test async IIFE fires `onExit` / `onAgentEnd` after stream completes.

Inject optional deps (`sessionMetadataStore`, etc.) for opencode-sdk isolation tests.

### 5.2 Registry test

`init-registry.test.ts` asserts all harness IDs are registered after `initHarnessRegistry()`. **Add your new `id` here** whenever you register a harness.

---

## 6. New harness checklist

- [ ] Supports both session modes: direct-harness sessions and main-room team sessions (see "Required harness capabilities")
- [ ] Direct-harness adapter added under `adapters/<name>/` (see [`../DIRECT_HARNESS_IMPLEMENTATION_GUIDE.md`](../DIRECT_HARNESS_IMPLEMENTATION_GUIDE.md))
- [ ] Local AI Gateway integrated where the SDK allows: gateway models in `listModels()` and `listProviders()`, and `assertGatewayModelSelection()` before spawn or session creation
- [ ] Gateway exception recorded when the SDK cannot route through the gateway (see "Gateway exception")
- [ ] `RemoteAgentService` fully implemented
- [ ] Extends `BaseCLIAgentService` (or documents why not)
- [ ] Lazy SDK load, keeper + async IIFE spawn, and `stop` override (see §3)
- [ ] `spawn` registers PID, updates `lastOutputAt` on output, cleans up on exit
- [ ] `index.ts` barrel export
- [ ] Registered in `init-registry.ts`
- [ ] `init-registry.test.ts` updated
- [ ] Add the harness surface assertions to `apps/webapp/tests/e2e/specs/downstream/deepseek-harness-surfaces.spec.ts`.
- [ ] Unit tests with mocked `deps` (and mocked SDK if applicable)
- [ ] No changes to daemon/use-case layers unless the contract requires it

---

## 7. Existing harness reference

| ID                | Kind                           | Direct harness | AI Gateway | Key files                                                                  |
| ----------------- | ------------------------------ | -------------- | ---------- | -------------------------------------------------------------------------- |
| `claude-sdk`      | SDK                            | Yes            | No         | `claude-sdk/claude-sdk-agent-service.ts`, `claude-sdk-stream-adapter.ts`   |
| `pi-sdk`          | SDK                            | Yes            | Yes        | `pi-sdk/pi-sdk-agent-service.ts`, `pi-sdk-stream-adapter.ts`               |
| `cursor-sdk`      | SDK                            | Yes            | No         | `cursor-sdk/cursor-sdk-agent-service.ts`, `cursor-sdk-stream-adapter.ts`   |
| `opencode-sdk`    | SDK (server)                   | Yes            | Yes        | `opencode-sdk/opencode-sdk-agent-service.ts`, `session-event-forwarder.ts` |
| `deepseek-sdk`    | Child process (stdio JSON-RPC) | Yes            | Yes        | `deepseek-sdk/deepseek-sdk-agent-service.ts`, `deepseek-sdk-package.ts`    |
| `codex-sdk`       | SDK                            | No             | No         | `codex-sdk/codex-sdk-agent-service.ts`, `codex-sdk-model-catalog.ts`       |
| `antigravity-sdk` | Python sidecar (JSON-RPC)      | No             | No         | `antigravity-sdk/antigravity-sdk-agent-service.ts`                         |

`codex-sdk` and `antigravity-sdk` have no direct-harness adapter. `claude-sdk`, `cursor-sdk`, `codex-sdk`, and `antigravity-sdk` have no local AI Gateway integration. These gaps are existing limitations. They are not acceptable for a new harness.

---

## 8. Kill / replace matrix (requestStart and daemon lifecycle)

When a new `agent.requestStart` arrives for the same chatroom+role, the daemon treats it as an idempotent ensure request. A live tracked process is kept, and the request returns `already_started`. The existing kill/replace path is reserved for explicit restart operations and for recovering persisted orphan processes after a daemon restart.

| Harness        | Tracked PID               | Process model                     | `stop()` behavior                                                                                                       | requestStart behavior                                       | Persisted orphan                       |
| -------------- | ------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------- |
| `opencode-sdk` | `opencode serve` server   | SDK client in-process + server PG | Override: forwarder stop → `session.interrupt` → base stop; removes session metadata                                    | idempotent when live; restart uses `doStop` → override stop | `stopPersistedProcess` → override stop |
| `cursor-sdk`   | Keeper `node -e …` child  | SDK in-process + keeper PG        | Override: abort resume wait → `run.cancel` → `agent.close` (skipped when `preserveForResume`) → base stop               | `doStop` → override stop                                    | `stopPersistedProcess` → override stop |
| `claude-sdk`   | Keeper `node -e …` child  | SDK in-process + keeper PG        | Override: abort resume wait → `query.interrupt()` → base stop                                                           | `doStop` → override stop                                    | `stopPersistedProcess` → override stop |
| `deepseek-sdk` | `dsh --profile sdk` child | Child process + stdio JSON-RPC    | Override: protocol `shutdown` drains persistence, then single-PID SIGTERM → poll → SIGKILL; removes the patch directory | idempotent when live; restart uses `doStop` → override stop | `stopPersistedProcess` → override stop |

Native harnesses (`cursor-sdk`, `opencode-sdk`, `pi-sdk`, `claude-sdk`, `codex-sdk`, `antigravity-sdk`, `deepseek-sdk`) idle in-process after each turn; the daemon injects tasks via `resumeTurnForSlot` instead of turn-end auto-resume.

`deepseek-sdk` runs both main-room and direct-harness sessions. A main-room child boots with `DSH_PERMISSION_MODE=workspace-write` and a widening `approval/request` gets `{ outcome: 'allowed-once' }`. Task text uses `session/prompt` only. One live child serves one session id, and `stop()` sends protocol `shutdown` then single-PID signals; it never signals the process group. A `wantResume` start stops the old child for the session id, opens a fresh child, and calls `session/resume`. Direct-harness sessions keep their current `DeepseekSdkHarness` and `DeepseekSdkSession` behavior.

A **restart** always kills via `doStop` regardless of resume state; a repeated
`requestStart` is an idempotent ensure when the daemon still tracks a live PID.

## Execution taxonomy

Roles are split into two execution kinds, defined in `src/domain/execution-kind.ts`:

<!-- prettier-ignore -->
| Kind            | Roles                                  | Native presence wiring                 | Example                |
| --------------- | -------------------------------------- | ------------------------------------------- | ---------------------- |
| `team_agent`    | planner, builder, enhancer (default for unknown) | Yes — standard native presence wiring       | Persistent and ephemeral team roles |
| `daemon_worker` | (none currently)                       | N/A                                         | Reserved for non-participant workers |

The enhancer is an ephemeral team role. Its participant row is registered by the backend when an enhancer job is claimed. Native harness presence helpers may report subsequent activity using the same participant lifecycle. The enhancer job subscriber does not duplicate that registration or run long-lived token activity.
