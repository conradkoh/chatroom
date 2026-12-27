/**
 * RemoteAgentService — interface for interacting with remote AI agent runtimes.
 *
 * Each agent runtime (OpenCode, Aider, etc.) implements this interface.
 * The daemon and CLI use this contract to spawn, stop, and query agents
 * without coupling to a specific runtime.
 */

import type { AgentHarness } from '@workspace/backend/src/domain/entities/agent.js';
import type { PromptSystemBody } from '@workspace/backend/src/domain/entities/prompt-record.js';

import type { TurnCompletionResult } from './turn-completion.js';
import type { SpawnPrompt } from '../../../../domain/entities/spawn-prompt.js';
import type { HarnessActivityEmitter } from '../harness-activity-emitter.js';

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * System bodies a provider adapter can prove it applied. A native adapter never observes the
 * CLI's `combined_init` text, so that member is excluded rather than duplicated.
 */
export type HarnessSystemPromptBody = Exclude<PromptSystemBody, { kind: 'combined_init' }>;

/** One system prompt the adapter proved it applied to this session. */
export interface SystemPromptObservation {
  /** Original send/configuration time — never the time the provider finished. */
  readonly observedAt: number;
  readonly body: HarnessSystemPromptBody;
}

/**
 * Text of one turn the harness proved it accepted, with its original dispatch time.
 * `observedAt` is the moment the transport call was accepted, not generation end.
 */
export interface DeliveryObservedInput {
  readonly text: string;
  readonly observedAt: number;
}

/** `DeliveryObservedInput` enriched by `AgentProcessManager` with the launching session's evidence. */
export interface AcceptedDeliveryObservation extends DeliveryObservedInput {
  /** Frozen system observation key of the launching session, when one was observed. */
  readonly systemKey?: string | undefined;
  /** Effective harness of the launching session. */
  readonly harness?: AgentHarness | undefined;
}

/** Adapter-side callback for one accepted turn. Synchronous and must never throw. */
export type DeliveryObservedCallback = (observation: DeliveryObservedInput) => void;

/**
 * Hand one observation to an optional observer. Passive capture (prd R7): a missing observer is
 * normal, and an observer fault is consumed here so it can never change what the adapter does with
 * the provider call.
 */
export function reportObservation<T>(
  observer: ((observation: T) => void) | undefined,
  observation: T
): void {
  if (observer === undefined) return;
  try {
    observer(observation);
  } catch {
    // Passive capture: a capture fault never changes provider behaviour.
  }
}

export interface VersionInfo {
  version: string;
  major: number;
}

/** Opaque context passed at spawn time and returned on exit/idle queries. */
export interface SpawnContext {
  machineId: string;
  chatroomId: string;
  role: string;
}

export type AgentLogLine = {
  stream: 'stdout' | 'stderr';
  message: string;
  level?: 'debug' | 'info' | 'warn' | 'error' | undefined;
};

export interface SpawnOptions {
  workingDir: string;
  /**
   * The immediate action or message to deliver to the agent.
   *
   * Constructed via `createSpawnPrompt()` at the use-case layer
   * (`agent-process-manager`) and guaranteed non-empty / non-whitespace by
   * the type system. Adapters MUST NOT inject their own fallback — the
   * invariant is centralised in `domain/entities/spawn-prompt.ts`.
   */
  prompt: SpawnPrompt;
  /**
   * The role/system prompt that establishes the agent's identity and context.
   * Always provided. Each service decides whether to pass it separately
   * (e.g. Pi's --system-prompt flag) or combine it with the prompt
   * (e.g. OpenCode prepends it to stdin input).
   */
  systemPrompt: string;
  model?: string | undefined;
  context: SpawnContext;
  /**
   * Daemon-resolved Convex URL — used to sanitize child env (backlog #2).
   * Production children have NO `CHATROOM_CONVEX_URL` even if parent shell does.
   */
  resolvedConvexUrl: string;
  /** When true, harness creates session but waits for resumeTurn before first user turn. */
  deferInitialTurn?: boolean | undefined;
  /** When true, continue the previous harness session for this context if one exists. */
  wantResume?: boolean | undefined;
  /**
   * Optional passive capture of the Chatroom instructions this session actually received.
   * Adapters call it after a proved application (and with `{ kind: 'none' }` when they
   * provably sent none). Never required, never awaited, never allowed to throw: a capture
   * fault must not change what the agent receives (prd R7).
   */
  onSystemPromptObserved?: ((observation: SystemPromptObservation) => void) | undefined;
}

/** Provider session identity notifications are retained for active SDK diagnostics. */
export interface HarnessSessionIdUpdatedInfo {
  correlationId: string;
  previousResumableId?: string | undefined;
  resumableId: string;
  source: 'provider_allocated' | 'provider_rotated';
}

export interface SpawnResult {
  pid: number;
  /**
   * `lifecycle.process.exited` — OS child or SDK keeper exited.
   * Stop reason is derived from exit code/signal (`agent_process.*`).
   */
  onExit: (
    cb: (info: { code: number | null; signal: string | null; context: SpawnContext }) => void
  ) => void;
  /** `lifecycle.output.activity` — stream or stdout/stderr activity. */
  onOutput: (cb: () => void) => void;
  /**
   * Typed harness activity signals for observability and first-progress presence reporting.
   * Emitters report transport/progress/waiting/failure signals; producers call beginTurn()
   * before each agent turn. Raw onOutput remains broad stream activity for liveness/logs.
   * Does not replace onAgentEnd. When present, wireTokenActivityReporting subscribes to
   * first typed progress per turn instead of throttled raw onOutput.
   */
  activityEmitter?: HarnessActivityEmitter | undefined;
  /**
   * Human-readable log lines for provider failure classification.
   * Implement on native SDK harnesses and other long-lived runtimes (see HARNESS_GUIDE.md §1, SpawnResult outputs).
   */
  onLogLine?: ((cb: (line: string) => void) => void) | undefined;
  /**
   * Lifecycle notification for one agent turn finishing, from the harness's
   * wire events (SDK e.g. `sdk.cursor.run.completed` or `sdk.opencode.session.idle`;
   * see `HarnessCapabilities.wireEvents`). The daemon's native turn-end path
   * consumes it. Harnesses derive it from the same finalized result as
   * `onTurnResult` and must not independently drive state. After `resumeTurn`,
   * the harness MUST be able to emit a subsequent notification for the new turn.
   * Sticky once-per-process latches are a bug.
   */
  onAgentEnd?: ((cb: () => void) => void) | undefined;
  /** Typed, exactly-once terminal result for each logical turn. */
  onTurnResult?: ((cb: (result: TurnCompletionResult) => void) => void) | undefined;
  /** Raw assistant text deltas for missed-handoff delivery on native turn-end. */
  onAssistantText?: ((cb: (text: string) => void) => void) | undefined;
  /** Harness session ID used for native delivery correlation. */
  harnessSessionId?: string | undefined;
  onHarnessSessionIdUpdated?:
    ((cb: (info: HarnessSessionIdUpdatedInfo) => void) => void) | undefined;
}

export interface ProcessInfo {
  pid: number;
  context: SpawnContext;
  lastOutputAt: number;
}

/** Optional flags for harness-specific stop behavior (e.g. resume-friendly user stop). */
// ─── Interface ────────────────────────────────────────────────────────────────

export interface RemoteAgentService {
  /** Unique string identifier (e.g. 'opencode-sdk', 'cursor-sdk') — used in DB, config, and type unions */
  readonly id: string;
  /** Human-readable display name (e.g. 'OpenCode', 'Cursor') — used in UI */
  readonly displayName: string;
  /** CLI command used to check installation and invoke this harness (e.g. 'opencode', 'codex') */
  readonly command: string;

  /**
   * Is the agent runtime installed on this machine?
   * Performs I/O (shell command execution) and may take time.
   */
  isInstalled(): Promise<boolean>;

  /**
   * What version is installed? Returns null if not installed or undetectable.
   * Performs I/O (shell command execution) and may take time.
   */
  getVersion(): Promise<VersionInfo | null>;

  /** List available AI models from the runtime. */
  listModels(): Promise<string[]>;

  /** Spawn an agent process. Returns PID + lifecycle callbacks. */
  spawn(options: SpawnOptions): Promise<SpawnResult>;

  /**
   * Send a prompt into a live in-process session (native task injection).
   * Only native SDK harnesses implement this; others omit it.
   *
   * Contract: starts (or queues) one turn. When that turn completes, the
   * harness MUST emit `SpawnResult.onAgentEnd` for it. Implementations may
   * use harness-private helpers (e.g. OpenCode `armTurnEnd`) — those MUST NOT
   * be added to this interface.
   */
  resumeTurn?(
    pid: number,
    prompt: string,
    onDeliveryObserved?: DeliveryObservedCallback
  ): Promise<void>;

  /** Stop an agent by PID (SIGTERM → wait → SIGKILL). */
  stop(pid: number): Promise<void>;

  /** Is this PID still alive? */
  isAlive(pid: number): boolean;

  /** Get all tracked processes with their context and activity timestamps. */
  getTrackedProcesses(): ProcessInfo[];

  /** Remove a process from tracking (call on cleanup). */
  untrack(pid: number): void;
}
