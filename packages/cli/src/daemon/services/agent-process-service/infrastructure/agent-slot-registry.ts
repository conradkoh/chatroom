// fallow-ignore-file complexity
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * AgentSlotRegistry — the in-memory slot mirror and subscriber set of the agent
 * process manager.
 *
 * The manager class is a facade over four focused modules. This module owns the
 * shared slot state: the key scheme, slot lookup, slot transitions, stop intent,
 * the serialized per-agent operation tails, and the subscriber sets that the
 * spawn, exit, and stop modules emit to.
 */
import { Cause, Data, Effect } from 'effect';

import { isProcessAlive } from '../../../../infrastructure/deps/process.js';
import type { AgentStateReadOptions } from '../../../../infrastructure/machine/daemon-state.js';
import type { AgentHarness } from '../../../../infrastructure/machine/types.js';
import type { AgentLifecycleRuntime } from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-runtime.js';
import type {
  AgentLifecycleSlot,
  OperationResult,
} from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-types.js';
import type { Signals } from '../../../../infrastructure/types/signals.js';
import type {
  AgentLifecycleFact,
  StoppedTarget,
} from '../../../domain/entities/agent-lifecycle-fact.js';
import type {
  AgentPresenceChangedHandler,
  AgentProcessSlotState,
  AgentSessionLostEvent,
  AgentSessionLostHandler,
  AgentStartedEvent,
  AgentStartedHandler,
  AgentTurnEndedHandler,
  AgentTurnProgressEvent,
  AgentTurnProgressHandler,
  AgentWorkspacePresence,
} from '../../../domain/entities/agent-process.js';
import {
  AGENT_SLOT_STATE,
  agentKey,
  isAgentSlotPresent,
  parseAgentKey,
} from '../../../domain/entities/agent-slot.js';
import type { NativeTurnPhase } from '../../../domain/entities/native-turn-phase.js';
import type { RemoteAgentService } from '../../../infrastructure/local/harness/services/remote-agent-service.js';
import type { AgentLifecycleOutboxResult } from '../../../infrastructure/outbox/agent-lifecycle-outbox.js';
import type { AgentLogSink } from '../../../infrastructure/repository/log/index.js';

/** One launch's frozen capture identity. Never serialized; contains no prompt text. */
export interface LaunchObservation {
  readonly harness: AgentHarness;
  /** Frozen observation key of the current system observation, once one was observed. */
  systemKey?: string | undefined;
}

export type AgentSlotState = AgentProcessSlotState;

/** APM's internal slot — mirrors AgentLifecycleSlot with imperative-compatible fields. */
export interface AgentSlot {
  state: AgentSlotState;
  pid?: number | undefined;
  harness?: AgentHarness | undefined;
  /** Immutable spawn correlation ID for native delivery gating and ledger. */
  harnessSessionId?: string | undefined;
  /** True once the live harness session has accepted a prompt turn. */
  hasServedTurn?: boolean | undefined;
  model?: string | undefined;
  workingDir?: string | undefined;
  startedAt?: number | undefined;
  /** Promise that resolves when a pending spawn or stop completes */
  pendingOperation?: Promise<OperationResult> | undefined;
  /** In-flight `ensureRunning` operation. `resetSlotAfterStop` clears `pendingOperation` mid-start, so the guard needs its own field. Stop and reset paths never clear this one; only its owner clears it in `finally`. */
  startOperation?: Promise<OperationResult> | undefined;
  /** Harness and model of the in-flight start; a second start with a different intent must not claim it started. */
  startIntent?: { agentHarness: AgentHarness; model: string | undefined } | undefined;
  /** Recent harness log lines for provider failure classification. */
  recentLogLines?: string[] | undefined;
  /** User's persisted reconnect-on-start preference for this run. */
  wantResume?: boolean | undefined;
  /** Turn-end already emitted startFailed for a terminal provider error. */
  terminalProviderFailureHandled?: boolean | undefined;
  /** Provider-unavailable event already emitted for this spawn. */
  providerUnavailableEmitted?: boolean | undefined;
  lastOutputAt?: number | undefined;
  /** Task last delivered to this native harness slot — sent on agent_end. */
  /** Native harness turn lifecycle — delivery control plane (not UI participant state). */
  nativeTurnPhase?: NativeTurnPhase | undefined;
  /** When the slot entered stopping — used to detect hung stop. */
  stoppingSince?: number | undefined;
  /** Monotonic token for the current stop attempt — bumped on stop claim and force-clear. */
  stopGeneration?: number | undefined;
  /** Stop intent remains set after the process is gone until an explicit start clears it. */
  stopRequested?: boolean | undefined;
  /** Expected process exit metadata for distinguishing intentional termination. */
  expectedStopReason?: string | undefined;
  expectedStopPid?: number | undefined;
  /** Backend stop command/target currently responsible for this stopping slot. */
  stopCommandId?: string | undefined;
  stopTargetKey?: string | undefined;
}

export interface AgentProcessManagerDeps {
  lifecycleOutbox: { enqueue: (fact: AgentLifecycleFact) => Promise<AgentLifecycleOutboxResult> };
  logEvent: (event: Record<string, unknown>) => Promise<void>;
  logSink?: AgentLogSink | undefined;
  agentServices: Map<string, RemoteAgentService>;
  /**
   * Backend client for Convex queries/mutations.
   * Uses `any` because the Convex client type is complex and varies by context.
   * All call sites use typed `api.*` references which provide compile-time safety.
   */
  backend: {
    query: (fn: any, args: any) => Promise<any>;
    mutation: (fn: any, args: any) => Promise<any>;
  };
  sessionId: string;
  machineId: string;
  processes: { kill: (pid: number, signal?: number | Signals) => void };
  clock: { delay: (ms: number) => Promise<void>; now: () => number };
  fs: { stat: (path: string) => Promise<{ isDirectory: () => boolean }> };
  persistence: {
    persistAgentPid: (
      machineId: string,
      chatroomId: string,
      role: string,
      pid: number,
      harness: AgentHarness,
      workingDir?: string
    ) => Promise<void>;
    clearAgentPid: (
      machineId: string,
      chatroomId: string,
      role: string,
      workingDir?: string
    ) => Promise<void>;
    listAgentEntries: (
      machineId: string,
      options?: AgentStateReadOptions
    ) => Promise<
      {
        chatroomId: string;
        role: string;
        entry: { pid: number; harness: AgentHarness; workingDir?: string };
      }[]
    >;
  };
  spawning: {
    shouldAllowSpawn: (
      chatroomId: string,
      reason: string
    ) => { allowed: boolean; retryAfterMs?: number | undefined };
    wouldAllowSpawn: (
      chatroomId: string,
      reason: string
    ) => { allowed: boolean; retryAfterMs?: number | undefined };
  };
  convexUrl: string;
}

export type ResolvedAgentProcessManagerDeps = AgentProcessManagerDeps;

export type AgentProcessManagerResetInput =
  | { readonly scope: 'chatroom'; readonly chatroomId: string }
  | { readonly scope: 'chatroom-role'; readonly chatroomId: string; readonly role: string };

// ─── Constants ────────────────────────────────────────────────────────────────

/** Max time to wait for agent stop before force-clearing a stuck stopping slot. */
export const STOPPING_TIMEOUT_MS = 30_000;

/** A slot subscriber threw or rejected. */
class SlotHandlerError extends Data.TaggedError('SlotHandlerError')<{
  readonly cause: unknown;
}> {}

/** A serialized per-agent operation rejected. */
class SerializedOperationError extends Data.TaggedError('SerializedOperationError')<{
  readonly cause: unknown;
  readonly message: string;
}> {}

/** Formats a caught value for the subscriber failure warnings. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs a synchronous subscriber; a thrown value is reported and never stops the others. */
function runIsolatedSyncHandler(run: () => void, report: (detail: string) => void): void {
  const exit = Effect.runSyncExit(
    Effect.try({
      try: run,
      catch: (cause) => new SlotHandlerError({ cause }),
    })
  );
  if (exit._tag === 'Failure') {
    const error = Cause.squash(exit.cause);
    report(errorMessage(error instanceof SlotHandlerError ? error.cause : error));
  }
}

// ─── Registry ─────────────────────────────────────────────────────────────────

export class AgentSlotRegistry {
  readonly deps: ResolvedAgentProcessManagerDeps;
  /** Mirror of lifecycle service slot state — used by sync getSlot/listActive. */
  readonly slots = new Map<string, AgentSlot>();
  /** Shared per-agent serialization boundary for public and internal operations. */
  readonly serializedOperationTails = new Map<string, Promise<void>>();
  /** Effect-native lifecycle service runtime (Phase 3). */
  readonly lifecycle: AgentLifecycleRuntime;
  private readonly agentTurnEndedHandlers = new Set<AgentTurnEndedHandler>();
  private readonly agentTurnProgressHandlers = new Set<AgentTurnProgressHandler>();
  private readonly agentStartedHandlers = new Set<AgentStartedHandler>();
  private readonly agentSessionLostHandlers = new Set<AgentSessionLostHandler>();
  private readonly agentPresenceChangedHandlers = new Set<AgentPresenceChangedHandler>();
  /** PIDs whose current in-flight turn already produced a typed terminal result. */
  private readonly typedCompletionSeenPids = new Set<number>();
  private agentTurnEndedSequence = 0;

  constructor(deps: ResolvedAgentProcessManagerDeps, lifecycle: AgentLifecycleRuntime) {
    this.deps = deps;
    this.lifecycle = lifecycle;
  }

  // ── Serialized operations ────────────────────────────────────────────────

  runSerializedForAgent<T>(
    key: { chatroomId: string; role: string; workingDir?: string },
    operation: () => Promise<T>
  ): Promise<T> {
    const serializedKey = agentKey(key.chatroomId, key.role, key.workingDir);
    const previous = this.serializedOperationTails.get(serializedKey) ?? Promise.resolve();
    const current = Effect.runPromise(
      Effect.gen(function* () {
        // An earlier operation's failure is its own outcome; the next operation still runs.
        yield* Effect.promise(() => previous).pipe(Effect.catchCause(() => Effect.void));
        return yield* Effect.tryPromise({
          try: operation,
          catch: (cause) => new SerializedOperationError({ cause, message: errorMessage(cause) }),
        });
      })
    );
    const tail = Promise.withResolvers<void>();
    this.serializedOperationTails.set(serializedKey, tail.promise);
    void Effect.runPromise(
      Effect.promise(() => current).pipe(
        Effect.catchCause(() => Effect.void),
        Effect.ensuring(
          Effect.sync(() => {
            if (this.serializedOperationTails.get(serializedKey) === tail.promise) {
              this.serializedOperationTails.delete(serializedKey);
            }
            tail.resolve();
          })
        )
      )
    );
    return current;
  }

  whenTurnEndsIdle(): Promise<void> {
    return (async () => {
      while (this.serializedOperationTails.size > 0) {
        await Promise.all([...this.serializedOperationTails.values()]);
      }
    })();
  }

  serializedOperationKeys(chatroomId?: string): string[] {
    return [...this.serializedOperationTails.keys()].filter((key) =>
      chatroomId === undefined ? true : key.startsWith(`${chatroomId}\u0000`)
    );
  }

  // ── Subscribers ──────────────────────────────────────────────────────────

  subscribeAgentTurnEnded(handler: AgentTurnEndedHandler): () => void {
    this.agentTurnEndedHandlers.add(handler);
    return () => this.agentTurnEndedHandlers.delete(handler);
  }

  subscribeAgentStarted(handler: AgentStartedHandler): () => void {
    this.agentStartedHandlers.add(handler);
    return () => this.agentStartedHandlers.delete(handler);
  }

  subscribeAgentSessionLost(handler: AgentSessionLostHandler): () => void {
    this.agentSessionLostHandlers.add(handler);
    return () => this.agentSessionLostHandlers.delete(handler);
  }

  subscribeAgentTurnProgress(handler: AgentTurnProgressHandler): () => void {
    this.agentTurnProgressHandlers.add(handler);
    return () => this.agentTurnProgressHandlers.delete(handler);
  }

  subscribeAgentPresenceChanged(handler: AgentPresenceChangedHandler): () => void {
    this.agentPresenceChangedHandlers.add(handler);
    return () => this.agentPresenceChangedHandlers.delete(handler);
  }

  nextAgentTurnEndedSequence(): number {
    return ++this.agentTurnEndedSequence;
  }

  turnEndedHandlers(): Iterable<AgentTurnEndedHandler> {
    return this.agentTurnEndedHandlers;
  }

  /**
   * Notify every presence handler. A throwing handler is logged and does not stop the others
   * or the caller. Call only as the last statement after a synchronous slot mutation.
   */
  notifyAgentPresenceChanged(): void {
    for (const handler of this.agentPresenceChangedHandlers) {
      runIsolatedSyncHandler(
        () => handler(),
        (detail) => console.warn(`[AgentProcessManager] presence handler failed: ${detail}`)
      );
    }
  }

  emitAgentTurnProgress(event: AgentTurnProgressEvent): void {
    for (const handler of this.agentTurnProgressHandlers) {
      runIsolatedSyncHandler(
        () => handler(event),
        (detail) =>
          console.warn(
            `[AgentProcessManager] turn-progress handler failed for ${event.role}@${event.chatroomId}: ${detail}`
          )
      );
    }
  }

  notifyAgentSessionLost(event: AgentSessionLostEvent): void {
    for (const handler of this.agentSessionLostHandlers) {
      runIsolatedSyncHandler(
        () => handler(event),
        (detail) =>
          console.warn(
            `[AgentProcessManager] native session-loss cleanup failed for ${event.role}@${event.chatroomId}: ${detail}`
          )
      );
    }
  }

  emitAgentStarted(event: AgentStartedEvent): void {
    for (const handler of this.agentStartedHandlers) {
      void Effect.runPromise(
        Effect.tryPromise({
          try: () => handler(event),
          catch: (cause) => new SlotHandlerError({ cause }),
        }).pipe(
          Effect.catchCause((cause) => {
            const error = Cause.squash(cause);
            const detail = error instanceof SlotHandlerError ? error.cause : error;
            return Effect.sync(() =>
              console.warn(
                `[AgentProcessManager] native delivery after start failed for ${event.role}@${event.chatroomId}: ${errorMessage(detail)}`
              )
            );
          })
        )
      );
    }
  }

  markTypedCompletion(pid: number): void {
    this.typedCompletionSeenPids.add(pid);
  }

  clearTypedCompletion(pid: number): void {
    this.typedCompletionSeenPids.delete(pid);
  }

  hasTypedCompletion(pid: number): boolean {
    return this.typedCompletionSeenPids.has(pid);
  }

  // ── Slot lookup ──────────────────────────────────────────────────────────

  getOrCreateSlot(key: string): AgentSlot {
    let slot = this.slots.get(key);
    if (!slot) {
      slot = { state: AGENT_SLOT_STATE.IDLE };
      this.slots.set(key, slot);
    }
    return slot;
  }

  updateSlotsMirror(chatroomId: string, role: string, slot: AgentLifecycleSlot): void {
    const key = agentKey(chatroomId, role, slot.workingDir);
    const existing = this.slots.get(key);
    if (!existing || existing.state !== slot.state || existing.pid !== slot.pid) {
      this.slots.set(key, {
        state: slot.state,
        pid: slot.pid,
        harness: slot.harness,
        harnessSessionId: slot.harnessSessionId,
        model: slot.model,
        workingDir: slot.workingDir,
        startedAt: slot.startedAt,
        recentLogLines: slot.recentLogLines,
        wantResume: slot.wantResume,
      });
    }
  }

  getSlotFromMirror(chatroomId: string, role: string, workingDir?: string): AgentSlot | undefined {
    return this.resolveSlotEntry(chatroomId, role, workingDir)?.slot;
  }

  resolveSlotEntry(
    chatroomId: string,
    role: string,
    workingDir?: string
  ): { key: string; slot: AgentSlot } | undefined {
    if (workingDir !== undefined) {
      const key = agentKey(chatroomId, role, workingDir);
      const slot = this.slots.get(key);
      return slot ? { key, slot } : undefined;
    }
    const legacyKey = agentKey(chatroomId, role);
    const legacy = this.slots.get(legacyKey);
    if (legacy) return { key: legacyKey, slot: legacy };
    const matches = [...this.slots.entries()].filter(([key]) => {
      const identity = parseAgentKey(key);
      return identity.chatroomId === chatroomId && identity.role === role.toLowerCase();
    });
    const match = matches[0];
    return matches.length === 1 && match ? { key: match[0], slot: match[1] } : undefined;
  }

  getSlot(chatroomId: string, role: string, workingDir?: string): AgentSlot | undefined {
    return this.getSlotFromMirror(chatroomId, role, workingDir);
  }

  listActive(): { chatroomId: string; role: string; slot: AgentSlot }[] {
    const result: { chatroomId: string; role: string; slot: AgentSlot }[] = [];
    for (const [key, slot] of this.slots) {
      if (slot.state === AGENT_SLOT_STATE.RUNNING || slot.state === AGENT_SLOT_STATE.SPAWNING) {
        const identity = parseAgentKey(key);
        result.push({ chatroomId: identity.chatroomId, role: identity.role, slot });
      }
    }
    return result;
  }

  listAllSlots(): { chatroomId: string; role: string; slot: AgentSlot }[] {
    const result: { chatroomId: string; role: string; slot: AgentSlot }[] = [];
    for (const [key, slot] of this.slots) {
      const identity = parseAgentKey(key);
      result.push({ chatroomId: identity.chatroomId, role: identity.role, slot });
    }
    return result;
  }

  /**
   * Present agents with a workingDir, derived from the current slots on every call.
   *
   * A running or stopping slot is excluded when its pid is dead, so a slot that exited without
   * an onExit callback does not count as present.
   */
  listWorkspacePresences(): AgentWorkspacePresence[] {
    const presences: AgentWorkspacePresence[] = [];
    for (const [key, slot] of this.slots) {
      const identity = parseAgentKey(key);
      const workingDir = identity.workingDir ?? slot.workingDir;
      if (!workingDir || !isAgentSlotPresent(slot)) continue;
      if (slot.state !== AGENT_SLOT_STATE.SPAWNING) {
        if (slot.pid === undefined || !isProcessAlive(this.deps.processes.kill, slot.pid)) continue;
      }
      presences.push({ chatroomId: identity.chatroomId, role: identity.role, workingDir });
    }
    return presences;
  }

  getDebugSlots(chatroomId?: string): {
    chatroomId: string;
    role: string;
    state: AgentSlotState;
    pid?: number;
    harness?: AgentHarness;
    model?: string;
    workingDir?: string;
    harnessSessionId?: string;
    startedAt?: number;
    pendingOperation: boolean;
    recentLogLines?: string[];
    wantResume?: boolean;
    lastOutputAt?: number;
    nativeTurnPhase?: NativeTurnPhase;
    stoppingSince?: number;
    stopRequested?: boolean;
    expectedStopReason?: string;
    expectedStopPid?: number;
    stopCommandId?: string;
    stopTargetKey?: string;
  }[] {
    return this.listAllSlots()
      .filter(({ chatroomId: id }) => chatroomId === undefined || id === chatroomId)
      .map(({ chatroomId: id, role, slot }) => ({
        chatroomId: id,
        role,
        state: slot.state,
        ...(slot.pid === undefined ? {} : { pid: slot.pid }),
        ...(slot.harness === undefined ? {} : { harness: slot.harness }),
        ...(slot.model === undefined ? {} : { model: slot.model }),
        ...(slot.workingDir === undefined ? {} : { workingDir: slot.workingDir }),
        ...(slot.harnessSessionId === undefined ? {} : { harnessSessionId: slot.harnessSessionId }),
        ...(slot.startedAt === undefined ? {} : { startedAt: slot.startedAt }),
        pendingOperation: slot.pendingOperation !== undefined,
        ...(slot.recentLogLines === undefined ? {} : { recentLogLines: slot.recentLogLines }),
        ...(slot.wantResume === undefined ? {} : { wantResume: slot.wantResume }),
        ...(slot.lastOutputAt === undefined ? {} : { lastOutputAt: slot.lastOutputAt }),
        ...(slot.nativeTurnPhase === undefined ? {} : { nativeTurnPhase: slot.nativeTurnPhase }),
        ...(slot.stoppingSince === undefined ? {} : { stoppingSince: slot.stoppingSince }),
        ...(slot.stopRequested === undefined ? {} : { stopRequested: slot.stopRequested }),
        ...(slot.expectedStopReason === undefined
          ? {}
          : { expectedStopReason: slot.expectedStopReason }),
        ...(slot.expectedStopPid === undefined ? {} : { expectedStopPid: slot.expectedStopPid }),
        ...(slot.stopCommandId === undefined ? {} : { stopCommandId: slot.stopCommandId }),
        ...(slot.stopTargetKey === undefined ? {} : { stopTargetKey: slot.stopTargetKey }),
      }));
  }

  // ── Slot transitions ─────────────────────────────────────────────────────

  isProcessPidAlive(pid: number): boolean {
    return isProcessAlive(this.deps.processes.kill, pid);
  }

  clearSlotRuntimeState(slot: AgentSlot): void {
    slot.state = AGENT_SLOT_STATE.IDLE;
    slot.pid = undefined;
    slot.harness = undefined;
    slot.harnessSessionId = undefined;
    slot.hasServedTurn = undefined;
    slot.model = undefined;
    slot.startedAt = undefined;
    slot.pendingOperation = undefined;
    slot.stoppingSince = undefined;
    slot.stopCommandId = undefined;
    slot.stopTargetKey = undefined;
    slot.nativeTurnPhase = undefined;
    this.notifyAgentPresenceChanged();
  }

  resetSlotIdle(slot: AgentSlot): void {
    slot.state = AGENT_SLOT_STATE.IDLE;
    slot.pendingOperation = undefined;
    slot.hasServedTurn = undefined;
    this.notifyAgentPresenceChanged();
  }

  resetSlotAfterExit(slot: AgentSlot): void {
    slot.state = AGENT_SLOT_STATE.IDLE;
    slot.pid = undefined;
    slot.startedAt = undefined;
    slot.pendingOperation = undefined;
    slot.nativeTurnPhase = undefined;
    slot.hasServedTurn = undefined;
    this.notifyAgentPresenceChanged();
  }

  resetSlotAfterStop(slot: AgentSlot): void {
    slot.state = AGENT_SLOT_STATE.IDLE;
    slot.pid = undefined;
    slot.startedAt = undefined;
    slot.pendingOperation = undefined;
    slot.stoppingSince = undefined;
    slot.hasServedTurn = undefined;
    this.notifyAgentPresenceChanged();
  }

  // ── Stop intent ──────────────────────────────────────────────────────────

  bumpStopGeneration(slot: AgentSlot): number {
    slot.stopGeneration = (slot.stopGeneration ?? 0) + 1;
    return slot.stopGeneration;
  }

  /** Claim stop intent before asynchronous termination begins. */
  markStopIntent(
    chatroomId: string,
    role: string,
    reason: string,
    pid?: number,
    workingDir?: string
  ): number {
    const resolvedWorkingDir =
      workingDir ??
      [...this.slots.entries()]
        .map(([key]) => ({ identity: parseAgentKey(key) }))
        .filter(
          ({ identity }) =>
            identity.chatroomId === chatroomId &&
            identity.role === role.toLowerCase() &&
            identity.workingDir !== undefined
        )
        .map(({ identity }) => identity.workingDir)
        .filter((candidate, index, candidates) => candidates.indexOf(candidate) === index)[0];
    const slot = this.getOrCreateSlot(agentKey(chatroomId, role, resolvedWorkingDir));
    if (slot.stopRequested) return slot.stopGeneration ?? 0;
    const generation = this.bumpStopGeneration(slot);
    slot.stopRequested = true;
    slot.expectedStopReason = reason;
    slot.expectedStopPid = pid;
    return generation;
  }

  /** Claim stop intent for all currently known agents in a chatroom. */
  markChatroomStopIntent(chatroomId: string, reason: string): void {
    for (const { chatroomId: cid, role, slot } of this.listAllSlots()) {
      if (cid === chatroomId) {
        this.markStopIntent(chatroomId, role, reason, slot.pid, slot.workingDir);
      }
    }
  }

  /**
   * Roles that hold stop intent in one room, including slots that own no
   * process. The identity directory is reported when the slot key names one.
   */
  listStopIntentTargets(chatroomId: string): StoppedTarget[] {
    const targets: StoppedTarget[] = [];
    for (const [key, slot] of this.slots) {
      if (slot.stopRequested !== true) continue;
      const identity = parseAgentKey(key);
      if (identity.chatroomId !== chatroomId) continue;
      const workingDir = identity.workingDir ?? slot.workingDir;
      targets.push({ role: identity.role, ...(workingDir === undefined ? {} : { workingDir }) });
    }
    return targets;
  }

  isStopRequested(
    chatroomId: string,
    role: string,
    generation?: number,
    workingDir?: string
  ): boolean {
    const slot = this.getSlotFromMirror(chatroomId, role, workingDir);
    if (!slot) return false;
    if (generation !== undefined && slot.stopGeneration !== generation) return true;
    return slot.stopRequested === true;
  }

  clearStopIntent(slot: AgentSlot): void {
    slot.stopRequested = false;
    slot.expectedStopReason = undefined;
    slot.expectedStopPid = undefined;
  }
}
