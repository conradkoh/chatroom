// fallow-ignore-file complexity code-duplication
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * AgentProcessManager — single authority for agent lifecycle management.
 *
 * Owns all state transitions, PID tracking, process spawning/killing,
 * rate limiting, and backend event emission.
 *
 * Phase 3: Facade over AgentLifecycleService. Slot state machine (Ref,
 * transitions, spawn/stop/exit brackets, restart decisions) is delegated
 * to AgentLifecycleService. APM retains: killExistingBeforeSpawn,
 * fs validation, init-prompt fetch, daemon-memory resume,
 * lifecycle outbox enqueue and local event logging (spawned/exited facts, etc.),
 * turn-end queue, and exit retry queue.
 *
 * State model per (chatroomId, role, workingDir):
 *   idle → spawning → running → idle (on exit)
 *                  ↘ idle (on failure)
 *   running → stopping → idle (on stop)
 *
 * Phase 1: standalone, no caller changes. Built and tested in isolation.
 */

import { AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS } from '@workspace/backend/config/reliability.js';
import type {
  AgentLaunchConfiguration,
  LaunchIntent,
} from '@workspace/backend/convex/validators/agent_lifecycle_fact.js';
import {
  DaemonStartReasonCode,
  isAutonomousDaemonWake,
  isExplicitDaemonStart,
} from '@workspace/backend/src/domain/entities/agent.js';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import type { SessionId } from 'convex-helpers/server/sessions';
import { Effect } from 'effect';

import { untrackChildPid } from './adapters/orphan-process-tracker.js';
import { isChatroomStopScopeActive } from './execute-stop-targets-adapter.js';
import { buildStopTargetDescriptor, runConfirmedStop } from './stop-agent-confirmed-adapter.js';
import type { ConfirmedStopAdapterDeps } from './stop-agent-confirmed-adapter.js';
import { api, type Id } from '../../../../api.js';
import {
  createPromptRecordWriter,
  type PromptRecordWritePort,
} from '../../../../infrastructure/convex/prompt-record-writer.js';
import { isProcessAlive } from '../../../../infrastructure/deps/process.js';
import type { AgentLogSink } from '../../../../infrastructure/log-server/index.js';
import type { AgentStateReadOptions } from '../../../../infrastructure/machine/daemon-state.js';
import type { AgentHarness } from '../../../../infrastructure/machine/types.js';
import { type AgentLifecyclePortAdapterDeps } from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-port-adapters.js';
import type { AgentLifecycleRuntime } from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-runtime.js';
import { createAgentLifecycleRuntime } from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-runtime.js';
import {
  AgentLifecycleService,
  type AgentLifecycleSlot,
  type EnsureRunningOpts,
  type HandleExitOpts,
  type OperationResult,
  type StopOpts,
} from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-types.js';
import { normalizeWorkingDirForLookup } from '../../../../infrastructure/services/workspace/normalize-working-dir.js';
import type { Signals } from '../../../../infrastructure/types/signals.js';
import {
  buildAgentLifecycleRevisionKey,
  buildAgentStatusFact,
  buildExitedLifecycleFact,
  type AgentExitAuditArgs,
  type AgentLifecycleFact,
} from '../../../domain/entities/agent-lifecycle-fact.js';
import {
  AGENT_SLOT_STATE,
  AGENT_START_DISPOSITION,
  isAgentSlotPresent,
  isAgentSlotStarted,
} from '../../../domain/entities/agent-slot.js';
import { AgentStopError } from '../../../domain/entities/agent-stop.js';
import type {
  AgentStopTargetDescriptor,
  AgentStopReason,
} from '../../../domain/entities/agent-stop.js';
import { resolveStopReason } from '../../../domain/entities/stop-reason.js';
import type { StopReason } from '../../../domain/entities/stop-reason.js';
import { resolveNativeSpawnPolicy } from '../../../domain/native-integration/spawn-policy.js';
import { appendRecentLogLine } from '../../../domain/usecase/append-recent-log-line.js';
import {
  classifyProviderErrorFromLogs,
  hasHarnessOutputStalled,
} from '../../../domain/usecase/classify-provider-error.js';
import { logDaemonAuditEvent } from '../../../infrastructure/event-stream/daemon-event-emitter.js';
import {
  emitNativeWaitingAfterSpawn,
  wireTokenActivityReporting,
} from '../../../infrastructure/local/harness/services/native-spawn-presence.js';
import type {
  AcceptedDeliveryObservation,
  AgentLogLine,
  DeliveryObservedCallback,
  RemoteAgentService,
  SpawnResult,
  SystemPromptObservation,
} from '../../../infrastructure/local/harness/services/remote-agent-service.js';
import type { TurnCompletionResult } from '../../../infrastructure/local/harness/services/turn-completion.js';
import type { AgentLifecycleOutboxResult } from '../../../infrastructure/outbox/agent-lifecycle-outbox.js';
import type {
  AgentPresenceChangedHandler,
  AgentProcessSlotState,
  AgentSessionLostEvent,
  AgentSessionLostHandler,
  AgentStartedHandler,
  AgentTurnEndedEvent,
  AgentTurnEndedHandler,
  AgentTurnProgressEvent,
  AgentTurnProgressHandler,
  AgentWorkspacePresence,
} from '../domain/entities/agent-process.js';
import {
  defaultNativeTurnPhase,
  setNativeTurnPhase,
  type NativeTurnPhase,
} from '../domain/usecase/native-turn-phase.js';
import type { AgentStartProbe } from '../service/ports/agent-process-lifecycle.js';

// ─── Types ────────────────────────────────────────────────────────────────────

// Re-exported from AgentLifecycleService — authoritative definitions.
// APM uses these for its imperative (async/await) public API.
export type {
  OperationResult,
  EnsureRunningOpts,
  StopOpts,
  HandleExitOpts,
} from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-types.js';
export type AgentSlotState = AgentProcessSlotState;

/**
 * Local interpretation of one in-memory slot at the stop-discovery boundary.
 * The slot is a mutable runtime mirror, so discovery classifies it once instead
 * of re-reading partial runtime fields in strict and best-effort consumers.
 */
type InMemoryStopDescriptor =
  | { kind: 'placeholder' }
  | { kind: 'idle_no_process' }
  | { kind: 'ambiguous' }
  | { kind: 'target'; pid: number; harness: AgentHarness; workingDir: string | undefined };

/**
 * A positive PID is a target in any state: an idle slot can still own a live
 * process after a failed stop followed by a denied start reset the state
 * without clearing the PID. Only harness-less slots fall back to persistence.
 */
function describeInMemoryStopSlot(slot: AgentSlot): InMemoryStopDescriptor {
  const { harness, pid, state, workingDir } = slot;
  if (!harness) return { kind: 'placeholder' };
  if (pid !== undefined && pid > 0) return { kind: 'target', pid, harness, workingDir };
  return state === AGENT_SLOT_STATE.IDLE ? { kind: 'idle_no_process' } : { kind: 'ambiguous' };
}

type AgentProcessManagerResetInput =
  | { readonly scope: 'chatroom'; readonly chatroomId: string }
  | { readonly scope: 'chatroom-role'; readonly chatroomId: string; readonly role: string };

/**
 * The authorized launch plus the surrounding start context. The harness, model
 * and directory are read from `configuration` so the values admitted by
 * authorization are the ones spawned, persisted and projected.
 */
type AuthorizedAgentStart = Omit<EnsureRunningOpts, keyof LaunchIntent> & {
  readonly configuration: AgentLaunchConfiguration;
};

interface ExitContext {
  harness: AgentHarness | undefined;
  model: string | undefined;
  workingDir: string | undefined;
  harnessSessionId: string | undefined;
  recentLogLines: string[] | undefined;
  stopReason: StopReason;
  terminalProviderFailureHandled: boolean;
}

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

export type {
  AgentSessionLostEvent,
  AgentStartedEvent,
  AgentTurnEndedEvent,
  AgentSessionLostHandler,
  AgentStartedHandler,
  AgentTurnEndedHandler,
} from '../domain/entities/agent-process.js';

/** One launch's frozen capture identity. Never serialized; contains no prompt text. */
interface LaunchObservation {
  readonly harness: AgentHarness;
  /** Frozen observation key of the current system observation, once one was observed. */
  systemKey?: string | undefined;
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

// ─── Helpers ──────────────────────────────────────────────────────────────────

const AGENT_KEY_SEPARATOR = '\u0000';

function agentKey(chatroomId: string, role: string, workingDir?: string): string {
  return [chatroomId, role.toLowerCase(), workingDir ?? ''].join(AGENT_KEY_SEPARATOR);
}

function parseAgentKey(key: string): {
  chatroomId: string;
  role: string;
  workingDir?: string;
} {
  const [chatroomId, role, workingDir] = key.split(AGENT_KEY_SEPARATOR);
  return { chatroomId, role, ...(workingDir ? { workingDir } : {}) };
}

function serializedAgentKey(chatroomId: string, role: string, workingDir?: string): string {
  return agentKey(chatroomId, role, workingDir);
}

// ─── Retry Queue Types ────────────────────────────────────────────────────────

/** Arguments for a queued agent.exited log event that failed and needs retry. */
interface RetryQueueItem {
  role: string;
  args: AgentExitAuditArgs;
}

/** Interval (ms) between retry attempts for failed agent exit events. */
const AGENT_EXIT_RETRY_INTERVAL_MS = 10_000;

/** Max time to wait for agent stop before force-clearing a stuck stopping slot. */
// fallow-ignore-next-line unused-export
export const STOPPING_TIMEOUT_MS = 30_000;

/** Interval between liveness sweeps that reap running agents whose process died without onExit. */
// fallow-ignore-next-line unused-export
export const AGENT_LIVENESS_SWEEP_INTERVAL_MS = 10_000;

// ─── Manager ──────────────────────────────────────────────────────────────────

type ResolvedAgentProcessManagerDeps = AgentProcessManagerDeps;

export class AgentProcessManager {
  private readonly deps: ResolvedAgentProcessManagerDeps;
  /** Mirror of lifecycle service slot state — used by sync getSlot/listActive. */
  private readonly slots = new Map<string, AgentSlot>();
  /** Latest harness session reconnect context per chatroom+role — in-memory only. */

  /** Queue of failed agent.exited log events awaiting retry. */
  private readonly exitRetryQueue: RetryQueueItem[] = [];
  /** Active retry interval timer handle, or null if queue is empty. */
  private exitRetryTimer: ReturnType<typeof setInterval> | null = null;
  /** Periodic liveness sweep handle, or null when the sweep is not running. */
  private livenessSweepTimer: ReturnType<typeof setInterval> | null = null;
  private readonly agentTurnEndedHandlers = new Set<AgentTurnEndedHandler>();
  private readonly agentTurnProgressHandlers = new Set<AgentTurnProgressHandler>();
  private agentTurnEndedSequence = 0;
  private readonly agentStartedHandlers = new Set<AgentStartedHandler>();
  private readonly agentSessionLostHandlers = new Set<AgentSessionLostHandler>();
  private readonly agentPresenceChangedHandlers = new Set<AgentPresenceChangedHandler>();
  /** PIDs whose current in-flight turn already produced a typed terminal result. */
  private readonly typedCompletionSeenPids = new Set<number>();
  /**
   * Passive-capture context of the current launch per slot object. Deliberately a WeakMap
   * keyed by the slot instance and never a field on `AgentSlot`: nothing here may appear in
   * the slot mirror or the debug/serialized projection, and a replacement session cannot
   * read a previous launch's context (design `### Exact native boundary`).
   */
  private readonly launchObservations = new WeakMap<AgentSlot, LaunchObservation>();
  /** Shared per-agent serialization boundary for public and internal operations. */
  private readonly serializedOperationTails = new Map<string, Promise<void>>();
  /** Effect-native lifecycle service runtime (Phase 3). */
  private readonly lifecycle: AgentLifecycleRuntime;

  constructor(deps: AgentProcessManagerDeps) {
    this.deps = {
      ...deps,
    };

    // Create lifecycle runtime — delegates slot state machine to AgentLifecycleService
    const portAdapterDeps: AgentLifecyclePortAdapterDeps = {
      spawning: this.deps.spawning,
      agentServices: this.deps.agentServices,
      sessionId: this.deps.sessionId,
      machineId: this.deps.machineId,
      convexUrl: this.deps.convexUrl,
      onAgentEnd: (args) => void this.runHandleAgentEnd(args),
    };
    this.lifecycle = createAgentLifecycleRuntime(portAdapterDeps);
  }

  runSerializedForAgent<T>(
    key: { chatroomId: string; role: string; workingDir?: string },
    operation: () => Promise<T>
  ): Promise<T> {
    const serializedKey = serializedAgentKey(key.chatroomId, key.role, key.workingDir);
    const previous = this.serializedOperationTails.get(serializedKey) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    const tail = current.then(
      () => undefined,
      () => undefined
    );
    this.serializedOperationTails.set(serializedKey, tail);
    void tail.finally(() => {
      if (this.serializedOperationTails.get(serializedKey) === tail) {
        this.serializedOperationTails.delete(serializedKey);
      }
    });
    return current;
  }

  private updateSlotsMirror(chatroomId: string, role: string, slot: AgentLifecycleSlot): void {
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

  private getSlotFromMirror(
    chatroomId: string,
    role: string,
    workingDir?: string
  ): AgentSlot | undefined {
    return this.resolveSlotEntry(chatroomId, role, workingDir)?.slot;
  }

  private resolveSlotEntry(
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

  whenTurnEndsIdle(): Promise<void> {
    return (async () => {
      while (this.serializedOperationTails.size > 0) {
        await Promise.all([...this.serializedOperationTails.values()]);
      }
    })();
  }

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

  /**
   * Reaps agents whose process is gone, then notifies presence once.
   *
   * - Running slots with a dead pid go through `handleExit`, so a reap matches a real exit: the
   *   slot resets, the exited fact is enqueued, and the pid is cleared.
   * - Stopping slots with a dead pid are cleared through `forceClearStuckStoppingSlot` once
   *   `STOPPING_TIMEOUT_MS` has elapsed. A stop whose harness call never resolves would otherwise
   *   keep the slot stopping forever.
   * - Live stopping slots are never touched, at any age. Spawning slots have no pid yet and are skipped.
   *
   * Each reap is isolated, so one failure does not stop the sweep. Returns the number of slots
   * reaped by either path. A sweep with nothing to reap writes nothing.
   */
  async reapDeadAgentProcesses(): Promise<number> {
    let reaped = 0;
    for (const [key, slot] of [...this.slots]) {
      if (slot.state !== AGENT_SLOT_STATE.RUNNING || slot.pid === undefined) continue;
      const pid = slot.pid;
      if (isProcessAlive(this.deps.processes.kill, pid)) continue;

      const identity = parseAgentKey(key);
      // The key carries the workingDir the slot was registered under. Pass it so handleExit finds
      // this exact slot instead of guessing among several workingDirs for the same role.
      const workingDir = identity.workingDir ?? slot.workingDir;
      try {
        await this.handleExit({
          chatroomId: identity.chatroomId,
          role: identity.role,
          workingDir,
          pid,
          code: null,
          signal: null,
        });
        if (slot.state !== AGENT_SLOT_STATE.RUNNING || slot.pid !== pid) reaped++;
      } catch (error) {
        console.warn(
          `[AgentProcessManager] liveness reap failed for ${identity.role}@${identity.chatroomId}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    reaped += await this.reapStoppingSlotsWithDeadPids();
    this.notifyAgentPresenceChanged();
    return reaped;
  }

  /**
   * Clears stopping slots whose process is gone and whose stop has timed out. Called by the sweep.
   *
   * Exactly-once: `forceClearStuckStoppingSlot` clears `slot.pid` before its first await. A stop that
   * resolves later sees the cleared pid and drops its exited fact (see `doStop`). Ownership is
   * re-checked with no await between the liveness read and the call.
   */
  private async reapStoppingSlotsWithDeadPids(): Promise<number> {
    let reaped = 0;
    for (const [key, slot] of [...this.slots]) {
      const pid = slot.pid;
      if (slot.state !== AGENT_SLOT_STATE.STOPPING || pid === undefined) continue;
      if (isProcessAlive(this.deps.processes.kill, pid) || !this.isStopTimedOut(slot)) continue;
      const identity = parseAgentKey(key);
      try {
        if (slot.state !== AGENT_SLOT_STATE.STOPPING || slot.pid !== pid) continue;
        await this.forceClearStuckStoppingSlot(
          key,
          slot,
          identity.chatroomId,
          identity.role,
          'daemon.stop_timeout'
        );
        reaped++;
        console.warn(
          `[AgentProcessManager] ⚠️ Reaped stopping slot with dead pid ${pid} for ${identity.role}@${identity.chatroomId}`
        );
      } catch (error) {
        console.warn(
          `[AgentProcessManager] stopping reap failed for ${identity.role}@${identity.chatroomId}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    return reaped;
  }

  /** True once a stopping slot has been stopping for STOPPING_TIMEOUT_MS. A slot with no stoppingSince counts as timed out. */
  private isStopTimedOut(slot: AgentSlot): boolean {
    return (
      slot.stoppingSince === undefined ||
      this.deps.clock.now() - slot.stoppingSince >= STOPPING_TIMEOUT_MS
    );
  }

  /**
   * Starts the periodic liveness sweep. Idempotent. The timer is unref'd so it never keeps the
   * daemon alive. Only the daemon runtime starts it; stop() and reset() never do.
   */
  startLivenessSweep(intervalMs = AGENT_LIVENESS_SWEEP_INTERVAL_MS): void {
    if (this.livenessSweepTimer !== null) return;
    this.livenessSweepTimer = setInterval(() => {
      void this.reapDeadAgentProcesses();
    }, intervalMs);
    this.livenessSweepTimer.unref?.();
  }

  /** Stops the periodic liveness sweep. Idempotent. */
  stopLivenessSweep(): void {
    if (this.livenessSweepTimer === null) return;
    clearInterval(this.livenessSweepTimer);
    this.livenessSweepTimer = null;
  }

  /**
   * Notify every presence handler. A throwing handler is logged and does not stop the others
   * or the caller. Call only as the last statement after a synchronous slot mutation.
   */
  private notifyAgentPresenceChanged(): void {
    for (const handler of this.agentPresenceChangedHandlers) {
      try {
        handler();
      } catch (error) {
        console.warn(
          `[AgentProcessManager] presence handler failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  }

  private emitAgentTurnProgress(event: AgentTurnProgressEvent): void {
    for (const handler of this.agentTurnProgressHandlers) {
      try {
        handler(event);
      } catch (error) {
        console.warn(
          `[AgentProcessManager] turn-progress handler failed for ${event.role}@${event.chatroomId}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  }

  // ── Public API ──────────────────────────────────────────────────────────

  private clearSlotRuntimeState(slot: AgentSlot): void {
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

  private bumpStopGeneration(slot: AgentSlot): number {
    slot.stopGeneration = (slot.stopGeneration ?? 0) + 1;
    return slot.stopGeneration;
  }

  /** Claim stop intent before asynchronous termination begins. */
  public markStopIntent(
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
  public markChatroomStopIntent(chatroomId: string, reason: string): void {
    for (const { chatroomId: cid, role, slot } of this.listAllSlots()) {
      if (cid === chatroomId) {
        this.markStopIntent(chatroomId, role, reason, slot.pid, slot.workingDir);
      }
    }
  }

  public isStopRequested(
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

  private clearStopIntent(slot: AgentSlot): void {
    slot.stopRequested = false;
    slot.expectedStopReason = undefined;
    slot.expectedStopPid = undefined;
  }

  /**
   * Refusal probe. Runs the same rate-limit and backend authorization checks as
   * `ensureRunning`, but takes no spawn token, mutates no slot and stops nothing.
   * The result is NOT carried to the spawn: `ensureRunning` authorizes again after the stop.
   *
   * A refusal is audited here because this probe is the shared first gate of every
   * destructive start path (restart, respawn, delivery replacement, cold session).
   * The write is audit-only: `emitStartRefused` enqueues no lifecycle status fact.
   */
  async probeStart(opts: EnsureRunningOpts): Promise<AgentStartProbe> {
    const result = await this.authorizeStart(opts, 'peek');
    if (result.ok) return { ok: true };
    await this.emitStartRefused(opts, result.result.error ?? 'start_rejected');
    return result;
  }

  /**
   * Whether a spawned pid is still a live OS process.
   *
   * Constraint: the in-memory slot state can lag a dead process, so a caller that
   * reports a start as ready must check the pid, not the slot state.
   */
  public isProcessPidAlive(pid: number): boolean {
    return isProcessAlive(this.deps.processes.kill, pid);
  }

  async ensureRunning(opts: EnsureRunningOpts): Promise<OperationResult> {
    if (isChatroomStopScopeActive(opts.chatroomId)) {
      return { success: false, error: 'stop_in_progress' };
    }
    const resolved = this.resolveSlotEntry(opts.chatroomId, opts.role, opts.workingDir);
    const existingSlot = resolved?.slot;
    if (
      isAutonomousDaemonWake(opts.reason) &&
      (!existingSlot ||
        !isAgentSlotStarted(existingSlot) ||
        existingSlot.pid === undefined ||
        !isProcessAlive(this.deps.processes.kill, existingSlot.pid))
    ) {
      return { success: false, error: 'agent_not_running' };
    }
    const key = resolved?.key ?? agentKey(opts.chatroomId, opts.role, opts.workingDir);
    const slot = resolved?.slot ?? this.getOrCreateSlot(key);
    // Explicit start supersedes a stop intent even when it joins an in-flight start.
    if (isExplicitDaemonStart(opts.reason)) {
      this.clearStopIntent(slot);
    }
    if (slot.startOperation) {
      return this.joinInFlightStart(slot, opts);
    }
    if (isExplicitDaemonStart(opts.reason)) {
      this.bumpStopGeneration(slot);
    } else if (slot.stopRequested) {
      return { success: false, error: 'stop_requested' };
    }
    // Stale slot — process died without onExit; reset before kill/spawn
    if (
      slot.state === AGENT_SLOT_STATE.RUNNING &&
      slot.pid &&
      !isProcessAlive(this.deps.processes.kill, slot.pid)
    ) {
      this.clearSlotRuntimeState(slot);
    }

    if (
      slot.state === AGENT_SLOT_STATE.STOPPING &&
      (slot.stoppingSince === undefined ||
        this.deps.clock.now() - slot.stoppingSince >= STOPPING_TIMEOUT_MS)
    ) {
      await this.forceClearStuckStoppingSlot(
        key,
        slot,
        opts.chatroomId,
        opts.role,
        'daemon.stop_timeout'
      );
    }

    if (slot.pendingOperation) {
      if (slot.state === AGENT_SLOT_STATE.STOPPING) {
        await slot.pendingOperation;
      } else {
        return slot.pendingOperation;
      }
    }

    // Start is an ensure operation. Once the daemon owns a live process for
    // this (chatroom, role), a repeated request must never tear it down or
    // replace its PID. Convex state is intentionally not consulted here.
    const pid = slot.pid;
    if (
      isAgentSlotStarted(slot) &&
      pid !== undefined &&
      isProcessAlive(this.deps.processes.kill, pid)
    ) {
      return {
        success: true,
        pid,
        disposition: AGENT_START_DISPOSITION.ALREADY_STARTED,
      };
    }

    const operation = this.executeEnsureRunning(key, slot, opts);
    slot.pendingOperation = operation;
    slot.startOperation = operation;
    slot.startIntent = { agentHarness: opts.agentHarness, model: opts.model };
    return operation;
  }

  private joinInFlightStart(slot: AgentSlot, opts: EnsureRunningOpts): Promise<OperationResult> {
    const sameIntent =
      slot.startIntent?.agentHarness === opts.agentHarness &&
      slot.startIntent?.model === opts.model;
    if (sameIntent) return slot.startOperation as Promise<OperationResult>;
    return Promise.resolve({
      success: true,
      ...(slot.pid === undefined ? {} : { pid: slot.pid }),
      disposition: AGENT_START_DISPOSITION.START_IN_PROGRESS,
    });
  }

  async resumeTurnForSlot(args: {
    chatroomId: string;
    role: string;
    prompt: string;
    workingDir?: string | undefined;
    onAcceptedDelivery?: ((observation: AcceptedDeliveryObservation) => void) | undefined;
  }): Promise<void> {
    const slot = this.getSlotFromMirror(args.chatroomId, args.role, args.workingDir);
    if (!slot?.pid || !slot.harness) {
      throw new Error(`No running agent for ${args.role}@${args.chatroomId}`);
    }
    const service = this.deps.agentServices.get(slot.harness);
    if (!service?.resumeTurn) {
      throw new Error(`Harness ${slot.harness} does not support resumeTurn`);
    }
    // Freeze the launch that issues this turn: an immediate stop, respawn or handoff must
    // not re-point the observation at a replacement session.
    const launch = this.launchObservations.get(slot);
    const onAcceptedDelivery = args.onAcceptedDelivery;
    const adapterCallback: DeliveryObservedCallback | undefined =
      onAcceptedDelivery === undefined
        ? undefined
        : (observed) => {
            try {
              onAcceptedDelivery({
                text: observed.text,
                observedAt: observed.observedAt,
                // Read at emission time: a first-turn system observation can land inside
                // the very turn that reports the delivery.
                ...(launch?.systemKey !== undefined ? { systemKey: launch.systemKey } : {}),
                ...(launch !== undefined ? { harness: launch.harness } : {}),
              });
            } catch {
              // Passive capture: an observer fault never changes turn dispatch.
            }
          };
    setNativeTurnPhase(slot, 'injecting');
    slot.hasServedTurn = true;
    this.typedCompletionSeenPids.delete(slot.pid);
    try {
      await service.resumeTurn(slot.pid, args.prompt, adapterCallback);
      setNativeTurnPhase(slot, 'turn_in_flight');
    } catch (err) {
      setNativeTurnPhase(slot, defaultNativeTurnPhase());
      throw err;
    }
  }

  async stop(opts: StopOpts): Promise<{ success: boolean }> {
    const slot = this.getSlotFromMirror(opts.chatroomId, opts.role, opts.workingDir);
    const resolvedOpts = {
      ...opts,
      ...(opts.workingDir === undefined && slot?.workingDir ? { workingDir: slot.workingDir } : {}),
    };
    const key = agentKey(opts.chatroomId, opts.role, resolvedOpts.workingDir);

    this.markStopIntent(
      resolvedOpts.chatroomId,
      resolvedOpts.role,
      resolvedOpts.reason,
      opts.pid ?? slot?.pid,
      resolvedOpts.workingDir
    );

    const earlyResult = await this.handleStopEarlyReturns(slot, resolvedOpts, key);
    if (earlyResult) {
      return earlyResult;
    }

    // At this point, slot is guaranteed to be defined with a pid; state already 'stopping'
    // and pendingOperation already set by handleStopEarlyReturns
    const actualSlot = slot as NonNullable<typeof slot>;
    if (actualSlot.pendingOperation) {
      await actualSlot.pendingOperation;
    }
    return { success: true };
  }

  async discoverStopTargets(
    chatroomId: string,
    options?: AgentStateReadOptions
  ): Promise<AgentStopTargetDescriptor[]> {
    const strict = options?.failureMode === 'strict';
    const targets = new Map<string, AgentStopTargetDescriptor>();
    // Physical identity: one OS process cannot serve two slots.
    const byPid = new Map<string, AgentStopTargetDescriptor>();

    const addTarget = (descriptor: {
      chatroomId: string;
      role: string;
      pid: number;
      harness: AgentHarness;
      workingDir?: string | undefined;
    }): void => {
      const target = buildStopTargetDescriptor({
        machineId: this.deps.machineId,
        chatroomId: descriptor.chatroomId,
        role: descriptor.role,
        pid: descriptor.pid,
        agentHarness: descriptor.harness,
        workingDir: descriptor.workingDir,
      });
      const pidKey = `${descriptor.chatroomId}|${descriptor.pid}`;
      const existing = byPid.get(pidKey);
      if (existing) {
        // Duplicate memory/persistence entry for the same process. Prefer the
        // descriptor that knows its directory, but never silently accept a
        // conflicting harness or directory.
        if (existing.agentHarness !== target.agentHarness)
          throw new Error(
            `conflicting stop descriptors for pid ${descriptor.pid} in room ${descriptor.chatroomId}`
          );
        const existingDir = existing.workingDir;
        const nextDir = target.workingDir;
        if (
          existingDir !== undefined &&
          nextDir !== undefined &&
          normalizeWorkingDirForLookup(existingDir) !== normalizeWorkingDirForLookup(nextDir)
        )
          throw new Error(
            `conflicting stop descriptors for pid ${descriptor.pid} in room ${descriptor.chatroomId}`
          );
        if (existingDir === undefined && nextDir !== undefined) {
          targets.delete(existing.targetKey);
          targets.set(target.targetKey, target);
          byPid.set(pidKey, target);
        }
        return;
      }
      byPid.set(pidKey, target);
      targets.set(target.targetKey, target);
    };

    for (const { chatroomId: cid, role, slot } of this.listAllSlots()) {
      if (cid !== chatroomId) continue;
      const descriptor = describeInMemoryStopSlot(slot);
      if (descriptor.kind === 'ambiguous') {
        // A non-idle slot with a harness and no pid is an ambiguous descriptor.
        if (strict) throw new Error(`invalid in-memory stop descriptor for ${role} in room ${cid}`);
        continue;
      }
      // A stop-intent placeholder and an idle slot with no pid own no process;
      // persistence is the remaining source for a placeholder's process.
      if (descriptor.kind !== 'target') continue;
      addTarget({
        chatroomId: cid,
        role,
        pid: descriptor.pid,
        harness: descriptor.harness,
        workingDir: descriptor.workingDir,
      });
    }

    try {
      for (const { chatroomId: cid, role, entry } of await this.deps.persistence.listAgentEntries(
        this.deps.machineId,
        options
      )) {
        if (cid !== chatroomId) continue;
        if (!entry.pid || entry.pid <= 0 || !entry.harness) {
          if (strict)
            throw new Error(`invalid persisted stop descriptor for ${role} in room ${cid}`);
          continue;
        }
        addTarget({
          chatroomId: cid,
          role,
          pid: entry.pid,
          harness: entry.harness,
          workingDir: entry.workingDir,
        });
      }
    } catch (error) {
      // An ordinary stop may act on the in-memory subset. A marked team-switch
      // stop owns a durable barrier, so a partial view must fail the command and
      // let the lease retry instead of acknowledging a stop that missed a
      // process known only to persistence.
      if (strict) throw error;
      console.warn(`[daemon] failed to discover stop targets: ${(error as Error).message}`);
    }
    return [...targets.values()];
  }

  /**
   * Waits for every admitted local lifecycle operation and in-flight start in a chatroom to settle.
   * Called after the room stop fence so a spawn cannot finish after discovery and escape the stop.
   */
  async awaitRoomLifecycleSettled(chatroomId: string, signal?: AbortSignal): Promise<void> {
    const pending = [
      ...new Set(
        [...this.slots.entries()]
          .filter(([key]) => parseAgentKey(key).chatroomId === chatroomId)
          .flatMap(([, slot]) => [slot.pendingOperation, slot.startOperation])
          .filter((op): op is Promise<OperationResult> => op !== undefined)
      ),
    ];
    if (pending.length === 0) return;
    if (signal?.aborted) throw signal.reason;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(`timed out waiting for admitted lifecycle operations in room ${chatroomId}`)
          ),
        AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS
      );
      timer.unref?.();
    });
    try {
      // An operation may fail; that is the operation's own outcome. The drain
      // only requires it to be finished.
      await Promise.race([Promise.allSettled(pending), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  getConfirmedStopAdapterDeps(): ConfirmedStopAdapterDeps {
    return {
      machineId: this.deps.machineId,
      sessionId: this.deps.sessionId,
      agentServices: this.deps.agentServices,
      processes: this.deps.processes,
      lifecycleOutbox: this.deps.lifecycleOutbox,
      logEvent: this.deps.logEvent,
      clock: this.deps.clock,
      killProcessWithFallback: this.killProcessWithFallback.bind(this),
    };
  }

  /** Associate a local stopping slot with the durable stop target being executed. */
  bindStopTarget(args: {
    chatroomId: string;
    role: string;
    pid: number;
    stopCommandId: string;
    targetKey: string;
    workingDir?: string | undefined;
  }): void {
    const slot = this.slots.get(agentKey(args.chatroomId, args.role, args.workingDir));
    if (!slot || slot.pid !== args.pid || slot.state !== AGENT_SLOT_STATE.STOPPING) return;
    slot.stopCommandId = args.stopCommandId;
    slot.stopTargetKey = args.targetKey;
  }

  private async handleStopEarlyReturns(
    slot: AgentSlot | undefined,
    opts: StopOpts,
    key: string
  ): Promise<{ success: boolean } | null> {
    if (!slot || slot.state === AGENT_SLOT_STATE.IDLE) {
      await this.killAndRecordForIdleSlot(slot, opts);
      return { success: true };
    }
    if (slot.state === AGENT_SLOT_STATE.STOPPING && slot.pendingOperation) {
      await slot.pendingOperation;
      return { success: true };
    }

    const pid = slot.pid;
    if (!pid) {
      slot.state = AGENT_SLOT_STATE.IDLE;
      slot.pendingOperation = undefined;
      this.notifyAgentPresenceChanged();
      return { success: true };
    }

    // CRITICAL: claim stopping synchronously, then start doStop and store the promise
    // so concurrent callers can await the same operation instead of spawning their own.
    slot.state = AGENT_SLOT_STATE.STOPPING;
    const stopGeneration = slot.stopGeneration ?? 0;
    slot.stoppingSince = this.deps.clock.now();
    const operation = this.doStop(key, slot, pid, opts, stopGeneration);
    slot.pendingOperation = operation;
    return null;
  }

  private async killAndRecordForIdleSlot(
    slot: AgentSlot | undefined,
    opts: StopOpts
  ): Promise<void> {
    const eventPid = opts.pid;
    if (eventPid && eventPid > 0) {
      try {
        this.deps.processes.kill(eventPid, 'SIGTERM');
      } catch {
        // Process may already be dead
      }
    }

    const exitArgs = {
      sessionId: this.deps.sessionId,
      machineId: this.deps.machineId,
      chatroomId: opts.chatroomId,
      role: opts.role,
      pid: eventPid ?? 0,
      stopReason: opts.reason,
      exitCode: undefined as number | undefined,
      signal: undefined as string | undefined,
      agentHarness: undefined as string | undefined,
    };
    this.recordAgentExit(opts.role, exitArgs, 'Failed to record agent exit (idle cleanup)');
  }

  // fallow-ignore-next-line complexity
  private async runHandleAgentEnd(opts: {
    chatroomId: string;
    role: string;
    workingDir?: string | undefined;
    pid: number;
    harness: AgentHarness;
    completion?: TurnCompletionResult;
  }): Promise<void> {
    const slot = [...this.slots.entries()].find(
      ([candidateKey, candidate]) =>
        candidateKey === agentKey(opts.chatroomId, opts.role, opts.workingDir) &&
        candidate.pid === opts.pid
    )?.[1];
    if (
      !slot ||
      slot.pid !== opts.pid ||
      slot.harness !== opts.harness ||
      slot.state !== AGENT_SLOT_STATE.RUNNING
    ) {
      console.log(
        `[AgentProcessManager] Ignoring stale agent_end: role=${opts.role} callbackPid=${opts.pid} currentPid=${slot?.pid ?? 'none'} currentState=${slot?.state ?? 'none'}`
      );
      return;
    }

    this.updateSlotsMirror(opts.chatroomId, opts.role, {
      state: slot?.state ?? AGENT_SLOT_STATE.IDLE,
      pid: slot?.pid,
      harness: slot?.harness,
      harnessSessionId: slot?.harnessSessionId,
      model: slot?.model,
      workingDir: slot?.workingDir,
      startedAt: slot?.startedAt,
      recentLogLines: slot?.recentLogLines,
      wantResume: slot?.wantResume,
    });

    const completionStatus = opts.completion?.status ?? 'completed';
    console.log(
      `[AgentProcessManager] lifecycle.turn.${completionStatus === 'completed' ? 'completed' : 'failed'}: role=${opts.role} pid=${opts.pid} harness=${opts.harness} status=${completionStatus} completion=${JSON.stringify(opts.completion ?? { status: 'completed' })}`
    );

    // Process-exit reconciliation has its own recovery path. Turn failures
    // are the completions that the task service must observe and decide on.
    if (completionStatus === 'process_exited') {
      setNativeTurnPhase(slot, defaultNativeTurnPhase());
      return;
    }
    this.maybeEmitProviderUnavailable(opts.chatroomId, opts.role, slot);

    const event: AgentTurnEndedEvent = {
      chatroomId: opts.chatroomId,
      role: opts.role,
      pid: opts.pid,
      harness: opts.harness,
      slot,
      eventId: `${opts.pid}:${++this.agentTurnEndedSequence}`,
      completion: opts.completion ?? {
        turnId: `${opts.pid}:${this.agentTurnEndedSequence}`,
        status: 'completed',
        source: 'agent-process-manager.agent-end',
      },
    };
    const dispositions = await Promise.all(
      [...this.agentTurnEndedHandlers].map((handler) => handler(event))
    );
    if (
      completionStatus !== 'completed' &&
      !dispositions.some((disposition) => disposition?.kind === 'release-slot')
    ) {
      console.warn(
        `[AgentProcessManager] Native turn slot held: no task-service disposition returned role=${opts.role} pid=${opts.pid} status=${completionStatus}`
      );
      return;
    }
    setNativeTurnPhase(slot, defaultNativeTurnPhase());
    console.log(
      `[AgentProcessManager] Native agent_end disposition accepted: role=${opts.role} status=${completionStatus} disposition=release-slot`
    );
  }

  async handleExit(opts: HandleExitOpts): Promise<void> {
    const slot = this.getSlotFromMirror(opts.chatroomId, opts.role, opts.workingDir);
    if (!slot || slot.pid !== opts.pid || slot.state === AGENT_SLOT_STATE.STOPPING) {
      return;
    }

    if (slot.stopRequested && slot.expectedStopPid === opts.pid) {
      return;
    }

    const stopReason: StopReason = resolveStopReason(opts.code, opts.signal);

    const ctx = this.captureExitContext(slot, opts, stopReason);
    setNativeTurnPhase(slot, defaultNativeTurnPhase());
    this.maybeEmitProviderUnavailable(opts.chatroomId, opts.role, slot);
    this.notifyAgentSessionLost({
      chatroomId: opts.chatroomId,
      role: opts.role,
      pid: opts.pid,
      ...(ctx.harnessSessionId ? { harnessSessionId: ctx.harnessSessionId } : {}),
    });

    const lifecyclePromise = this.lifecycle.runPromise(
      Effect.gen(function* () {
        const svc = yield* AgentLifecycleService;
        yield* svc.handleExit({
          chatroomId: opts.chatroomId,
          role: opts.role,
          workingDir: slot.workingDir,
          pid: opts.pid,
          code: opts.code,
          signal: opts.signal,
        });
      })
    );

    this.resetSlotAfterExit(slot);
    void this.emitExitEvent(slot, opts, ctx);
    try {
      await this.deps.persistence.clearAgentPid(
        this.deps.machineId,
        opts.chatroomId,
        opts.role,
        slot.workingDir
      );
    } catch {
      // Non-critical
    }
    this.untrackAllServices(opts.pid);

    void lifecyclePromise.catch(() => {
      // Lifecycle error — exit bookkeeping has already been recorded.
    });
  }

  private captureExitContext(
    slot: AgentSlot,
    opts: HandleExitOpts,
    stopReason: StopReason
  ): ExitContext {
    return {
      harness: slot.harness,
      model: slot.model,
      workingDir: slot.workingDir,
      harnessSessionId: slot.harnessSessionId,
      recentLogLines: slot.recentLogLines,
      stopReason,
      terminalProviderFailureHandled: slot.terminalProviderFailureHandled === true,
    };
  }

  private resetSlotAfterExit(slot: AgentSlot): void {
    slot.state = AGENT_SLOT_STATE.IDLE;
    slot.pid = undefined;
    slot.startedAt = undefined;
    slot.pendingOperation = undefined;
    slot.nativeTurnPhase = undefined;
    slot.hasServedTurn = undefined;
    this.notifyAgentPresenceChanged();
  }

  private emitExitEvent(slot: AgentSlot, opts: HandleExitOpts, ctx: ExitContext): Promise<void> {
    const stopReason = ctx.stopReason;
    const exitArgs = {
      sessionId: this.deps.sessionId,
      machineId: this.deps.machineId,
      chatroomId: opts.chatroomId,
      role: opts.role,
      pid: opts.pid,
      stopReason,
      stopSignal: stopReason === 'agent_process.signal' ? (opts.signal ?? undefined) : undefined,
      exitCode: opts.code ?? undefined,
      signal: opts.signal ?? undefined,
      agentHarness: ctx.harness,
    };
    return this.recordAgentExit(opts.role, exitArgs, 'Failed to record agent exit event');
  }

  private untrackAllServices(pid: number): void {
    for (const service of this.deps.agentServices.values()) {
      service.untrack(pid);
    }
  }

  private maybeEmitProviderUnavailable(
    chatroomId: string,
    role: string,
    slot: AgentSlot | undefined
  ): void {
    if (!slot || slot.harness !== 'codex-sdk' || slot.providerUnavailableEmitted) return;
    if (!hasHarnessOutputStalled(slot.lastOutputAt, this.deps.clock.now())) return;
    const classification = classifyProviderErrorFromLogs(slot.recentLogLines ?? []);
    if (!classification) return;

    slot.providerUnavailableEmitted = true;
    void logDaemonAuditEvent(this.deps.logEvent, {
      type: 'agent.providerUnavailable',
      chatroomId,
      role,
      machineId: this.deps.machineId,
      reason: classification.reason,
      model: slot.model ?? '',
      message: classification.message,
    });
    void this.deps.lifecycleOutbox
      .enqueue(
        buildAgentStatusFact({
          chatroomId,
          role,
          status: 'error',
          errorSource: 'runtime',
          errorCode: classification.reason,
          errorMessage: `${classification.message}${slot.model ? ` (model: ${slot.model})` : ''}`,
          emittedAt: this.deps.clock.now(),
        })
      )
      .catch(() => {});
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
   * Return a JSON-safe diagnostic snapshot of the manager's local state.
   * This is intentionally read-only and is exposed only through the local
   * daemon diagnostics endpoint.
   */
  getDebugState(chatroomId?: string): {
    slots: {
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
    }[];
    serializedOperationKeys: string[];
    exitRetryQueue: { chatroomId: string; role: string }[];
  } {
    const slots = this.listAllSlots()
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
    const serializedOperationKeys = [...this.serializedOperationTails.keys()].filter((key) =>
      chatroomId === undefined ? true : key.startsWith(`${chatroomId}${AGENT_KEY_SEPARATOR}`)
    );
    const exitRetryQueue = this.exitRetryQueue
      .filter(({ args }) => chatroomId === undefined || args.chatroomId === chatroomId)
      .map(({ args, role }) => ({ chatroomId: args.chatroomId, role }));
    return { slots, serializedOperationKeys, exitRetryQueue };
  }

  /** Force-clear slots stuck in stopping beyond STOPPING_TIMEOUT_MS. Returns true if cleared. */
  async clearStuckStoppingSlot(
    chatroomId: string,
    role: string,
    options?: { clearStopIntent?: boolean; workingDir?: string | undefined }
  ): Promise<boolean> {
    const slot = this.getSlotFromMirror(chatroomId, role, options?.workingDir);
    if (!slot || slot.state !== AGENT_SLOT_STATE.STOPPING) {
      return false;
    }
    const key = agentKey(chatroomId, role, slot.workingDir);
    if (!this.isStopTimedOut(slot)) {
      return false;
    }
    await this.forceClearStuckStoppingSlot(
      key,
      slot,
      chatroomId,
      role,
      'daemon.stop_timeout',
      options?.clearStopIntent
    );
    console.warn(`[AgentProcessManager] ⚠️ Cleared stuck stopping slot for ${role}@${chatroomId}`);
    return true;
  }

  /** Force-clear every in-memory slot stuck in stopping. Returns count cleared. */
  async clearAllStuckStoppingSlots(): Promise<number> {
    let cleared = 0;
    for (const { chatroomId, role, slot } of this.listAllSlots()) {
      if (await this.clearStuckStoppingSlot(chatroomId, role, { workingDir: slot.workingDir })) {
        cleared++;
      }
    }
    return cleared;
  }

  /**
   * Stop all known agent processes and clear manager/runtime state.
   *
   * Reset is deliberately explicit and destructive to in-memory coordination
   * state: the next command starts from an empty manager rather than inheriting
   * stale slots, session snapshots, or retry work from the previous state.
   */
  async reset(input: AgentProcessManagerResetInput): Promise<void> {
    const roleKey = input.scope === 'chatroom-role' ? input.role.toLowerCase() : undefined;
    const matchesScope = (candidateChatroomId: string, candidateRole: string): boolean =>
      candidateChatroomId === input.chatroomId &&
      (roleKey === undefined || candidateRole.toLowerCase() === roleKey);
    const knownEntries = new Map<
      string,
      {
        chatroomId: string;
        role: string;
        pid: number;
        harness: AgentHarness;
        workingDir?: string | undefined;
      }
    >();

    for (const { chatroomId: slotChatroomId, role, slot } of this.listAllSlots()) {
      if (!matchesScope(slotChatroomId, role)) continue;
      if (slot.pid && slot.harness) {
        knownEntries.set(agentKey(slotChatroomId, role, slot.workingDir), {
          chatroomId: slotChatroomId,
          role,
          pid: slot.pid,
          harness: slot.harness,
          workingDir: slot.workingDir,
        });
      }
    }

    try {
      for (const {
        chatroomId: entryChatroomId,
        role,
        entry,
      } of await this.deps.persistence.listAgentEntries(this.deps.machineId)) {
        if (!matchesScope(entryChatroomId, role)) continue;
        knownEntries.set(agentKey(entryChatroomId, role, entry.workingDir), {
          chatroomId: entryChatroomId,
          role,
          pid: entry.pid,
          harness: entry.harness,
          workingDir: entry.workingDir,
        });
      }
    } catch {
      // In-memory state can still be reset when persistence is unavailable.
    }

    for (const { chatroomId, role, pid, harness, workingDir } of knownEntries.values()) {
      await this.stopPersistedProcess(pid, harness);
      await this.clearAgentPidQuietly(chatroomId, role, workingDir);
    }

    for (let i = this.exitRetryQueue.length - 1; i >= 0; i--) {
      const item = this.exitRetryQueue[i];
      if (item && matchesScope(item.args.chatroomId, item.role)) this.exitRetryQueue.splice(i, 1);
    }
    if (this.exitRetryQueue.length === 0) this.stopExitRetryTimer();
    for (const key of [...this.slots.keys()]) {
      const identity = parseAgentKey(key);
      if (matchesScope(identity.chatroomId, identity.role)) this.slots.delete(key);
    }
    this.notifyAgentPresenceChanged();
    await this.lifecycle.runPromise(
      Effect.gen(function* () {
        const svc = yield* AgentLifecycleService;
        yield* svc.reset(input);
      })
    );
  }

  // ── Private ─────────────────────────────────────────────────────────────

  private getOrCreateSlot(key: string): AgentSlot {
    let slot = this.slots.get(key);
    if (!slot) {
      slot = { state: AGENT_SLOT_STATE.IDLE };
      this.slots.set(key, slot);
    }
    return slot;
  }

  private async stopPersistedProcess(pid: number, harness: AgentHarness): Promise<void> {
    const service = this.deps.agentServices.get(harness);
    if (service) {
      try {
        await service.stop(pid);
        service.untrack(pid);
      } catch {
        // Process cleanup is best-effort
      }
    } else {
      try {
        this.deps.processes.kill(-pid, 'SIGTERM');
      } catch {
        // Process may already be dead
      }

      for (const svc of this.deps.agentServices.values()) {
        svc.untrack(pid);
      }
    }

    untrackChildPid(pid);
  }

  /**
   * Kill any live agent process for this chatroom+role before spawning.
   * Covers in-memory slot PIDs and persisted PIDs (orphans after restart).
   */
  private async killExistingBeforeSpawn(
    chatroomId: string,
    role: string,
    workingDir?: string
  ): Promise<void> {
    const key = agentKey(chatroomId, role, workingDir);
    await this.killInMemorySlotIfAlive(key, chatroomId, role, workingDir);
    await this.killPersistedProcessIfAlive(chatroomId, role, workingDir);
  }

  private async killInMemorySlotIfAlive(
    key: string,
    chatroomId: string,
    role: string,
    workingDir?: string
  ): Promise<void> {
    const slot = this.slots.get(key);
    if (
      slot?.pid &&
      isProcessAlive(this.deps.processes.kill, slot.pid) &&
      (slot.state === AGENT_SLOT_STATE.RUNNING || slot.state === AGENT_SLOT_STATE.SPAWNING)
    ) {
      const pid = slot.pid;
      slot.state = AGENT_SLOT_STATE.STOPPING;
      const stopGeneration = this.bumpStopGeneration(slot);
      slot.stoppingSince = this.deps.clock.now();
      await this.doStop(
        key,
        slot,
        pid,
        { chatroomId, role, reason: DaemonStartReasonCode.RESPAWN, workingDir },
        stopGeneration
      );
    }
  }

  private async killPersistedProcessIfAlive(
    chatroomId: string,
    role: string,
    workingDir?: string
  ): Promise<void> {
    let entries: {
      chatroomId: string;
      role: string;
      entry: { pid: number; harness: AgentHarness; workingDir?: string };
    }[] = [];
    try {
      entries = await this.deps.persistence.listAgentEntries(this.deps.machineId);
    } catch {
      return;
    }

    const persisted = entries.find(
      (e) =>
        e.chatroomId === chatroomId &&
        e.role.toLowerCase() === role.toLowerCase() &&
        (!workingDir || !e.entry.workingDir || e.entry.workingDir === workingDir)
    );
    if (!persisted) {
      return;
    }

    const { pid, harness } = persisted.entry;
    if (!isProcessAlive(this.deps.processes.kill, pid)) {
      await this.deps.persistence
        .clearAgentPid(this.deps.machineId, chatroomId, role, workingDir)
        .catch(() => {});
      return;
    }

    const key = agentKey(chatroomId, role, workingDir);
    const currentSlot = this.slots.get(key);
    if (currentSlot?.pid === pid && currentSlot.state !== AGENT_SLOT_STATE.IDLE) {
      return;
    }

    await this.stopPersistedProcess(pid, harness);

    const exitArgs = {
      sessionId: this.deps.sessionId,
      machineId: this.deps.machineId,
      chatroomId,
      role,
      pid,
      stopReason: 'daemon.respawn' as const,
      exitCode: undefined as number | undefined,
      signal: undefined as string | undefined,
      agentHarness: harness,
    };
    this.recordAgentExit(role, exitArgs, 'Failed to record agent exit before respawn');

    await this.clearAgentPidQuietly(chatroomId, role, workingDir);
  }

  /**
   * Record a refused admission as an audit event.
   *
   * Constraint: audit only. A refusal must not enqueue a lifecycle status fact,
   * because a live agent keeps its current status when a replacement is refused.
   */
  private async emitStartRefused(opts: EnsureRunningOpts, error: string): Promise<void> {
    console.log(
      `[AgentProcessManager] start refused: chatroom=${opts.chatroomId} role=${opts.role} reason=${opts.reason} error=${error}`
    );
    try {
      await logDaemonAuditEvent(this.deps.logEvent, {
        type: 'agent.startFailed',
        chatroomId: opts.chatroomId,
        role: opts.role,
        machineId: this.deps.machineId,
        agentHarness: opts.agentHarness,
        workingDir: opts.workingDir,
        reason: opts.reason,
        error,
        ...(opts.taskId === undefined ? {} : { taskId: opts.taskId }),
      });
    } catch (logError) {
      console.log(
        `   ⚠️  Failed to record refused start for ${opts.role}: ${(logError as Error).message}`
      );
    }
  }

  private async executeEnsureRunning(
    key: string,
    slot: AgentSlot,
    opts: EnsureRunningOpts
  ): Promise<OperationResult> {
    try {
      const priorState = slot.state;
      slot.state = AGENT_SLOT_STATE.SPAWNING;
      this.notifyAgentPresenceChanged();
      let admission: Awaited<ReturnType<AgentProcessManager['authorizeStart']>>;
      try {
        admission = await this.authorizeStart(opts, 'consume');
      } catch (error) {
        slot.state = priorState;
        try {
          this.notifyAgentPresenceChanged();
        } catch (notifyError) {
          console.warn(
            '[AgentProcessManager] Failed to notify after start authorization error',
            notifyError
          );
        }
        const message = error instanceof Error ? error.message : String(error);
        const failure = `authorization_failed: ${message}`;
        await this.emitStartRefused(opts, failure);
        return { success: false, error: failure };
      }
      if (!admission.ok) {
        // Refusal must not disturb a live process: restore what was there before admission.
        slot.state = priorState;
        this.notifyAgentPresenceChanged();
        await this.emitStartRefused(opts, admission.result.error ?? 'start_rejected');
        return admission.result;
      }
      await this.killExistingBeforeSpawn(opts.chatroomId, opts.role, opts.workingDir);
      slot.state = AGENT_SLOT_STATE.SPAWNING;
      this.notifyAgentPresenceChanged();
      return await this.launchAuthorizedStart(key, slot, admission.start);
    } finally {
      if (slot.pendingOperation) {
        slot.pendingOperation = undefined;
      }
      slot.startOperation = undefined;
      slot.startIntent = undefined;
    }
  }

  private recordAgentExit(
    role: string,
    exitArgs: AgentExitAuditArgs,
    failureLog: string
  ): Promise<void> {
    void logDaemonAuditEvent(this.deps.logEvent, { type: 'agent.exited', ...exitArgs }).catch(
      (err: Error) => {
        console.log(`   ⚠️  ${failureLog}: ${err.message}`);
        this.queueExitRetry({ role, args: exitArgs });
      }
    );
    const emittedAt = this.deps.clock.now();
    return this.deps.lifecycleOutbox
      .enqueue(buildExitedLifecycleFact(exitArgs, emittedAt))
      .then(() => undefined)
      .catch((err: Error) => {
        console.log(`   ⚠️  Failed to enqueue agent exited lifecycle fact: ${err.message}`);
      });
  }

  private async clearAgentPidQuietly(
    chatroomId: string,
    role: string,
    workingDir?: string
  ): Promise<void> {
    try {
      await this.deps.persistence.clearAgentPid(this.deps.machineId, chatroomId, role, workingDir);
    } catch {
      // Non-critical
    }
  }

  public async syncSlotsAfterScopedStop(result: {
    targets: {
      target: { chatroomId: string; role: string; pid: number; workingDir?: string | undefined };
    }[];
  }): Promise<void> {
    for (const { target } of result.targets) {
      const slot = this.slots.get(agentKey(target.chatroomId, target.role, target.workingDir));
      // A stop result may arrive after the old slot was already removed. If a
      // slot is present, it must still identify the stopped PID.
      if (slot && slot.pid !== target.pid) continue;
      if (!slot) continue;
      this.resetSlotAfterStop(slot);
      await this.clearAgentPidQuietly(target.chatroomId, target.role, target.workingDir);
    }
  }

  private notifyAgentSessionLost(event: AgentSessionLostEvent): void {
    for (const handler of this.agentSessionLostHandlers) {
      try {
        handler(event);
      } catch (error) {
        console.warn(
          `[AgentProcessManager] native session-loss cleanup failed for ${event.role}@${event.chatroomId}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  }

  /**
   * Queue a failed agent.exited log event for retry.
   * Starts the retry interval timer if not already running.
   */
  private queueExitRetry(item: RetryQueueItem): void {
    this.exitRetryQueue.push(item);
    if (this.exitRetryTimer === null) {
      this.exitRetryTimer = setInterval(() => {
        void this.drainExitRetryQueue();
      }, AGENT_EXIT_RETRY_INTERVAL_MS);
      // Allow process to exit even if the timer is still active
      this.exitRetryTimer.unref?.();
    }
  }

  /**
   * Attempt to flush all queued agent exit events.
   * Successful items are removed; failures remain for the next cycle.
   * When the queue is empty, the retry interval is stopped.
   */
  private async drainExitRetryQueue(): Promise<void> {
    if (this.exitRetryQueue.length === 0) {
      this.stopExitRetryTimer();
      return;
    }

    console.log(
      `[AgentProcessManager] Retrying ${this.exitRetryQueue.length} pending agent exit event(s)...`
    );

    // Iterate in reverse so splice by index is safe
    for (let i = this.exitRetryQueue.length - 1; i >= 0; i--) {
      const item = this.exitRetryQueue[i];
      try {
        await logDaemonAuditEvent(this.deps.logEvent, { type: 'agent.exited', ...item.args });
        this.exitRetryQueue.splice(i, 1);
        console.log(
          `[AgentProcessManager] ✅ Successfully retried agent exit event for ${item.role}`
        );
      } catch {
        // Keep in queue for next cycle
      }
    }

    if (this.exitRetryQueue.length === 0) {
      this.stopExitRetryTimer();
    }
  }

  private stopExitRetryTimer(): void {
    if (this.exitRetryTimer !== null) {
      clearInterval(this.exitRetryTimer);
      this.exitRetryTimer = null;
    }
  }

  private resetSlotIdle(slot: AgentSlot): void {
    slot.state = AGENT_SLOT_STATE.IDLE;
    slot.pendingOperation = undefined;
    slot.hasServedTurn = undefined;
    this.notifyAgentPresenceChanged();
  }

  private checkRateLimitGate(
    opts: EnsureRunningOpts,
    mode: 'consume' | 'peek'
  ): OperationResult | null {
    const spawnCheck =
      mode === 'consume'
        ? this.deps.spawning.shouldAllowSpawn(opts.chatroomId, opts.reason)
        : this.deps.spawning.wouldAllowSpawn(opts.chatroomId, opts.reason);
    if (!spawnCheck.allowed) {
      return { success: false, error: 'rate_limited' };
    }
    return null;
  }

  private async validateWorkingDirGate(
    start: AuthorizedAgentStart,
    slot: AgentSlot
  ): Promise<OperationResult | null> {
    const { workingDir } = start.configuration;
    try {
      const dirStat = await this.deps.fs.stat(workingDir);
      if (!dirStat.isDirectory()) {
        this.resetSlotIdle(slot);
        return {
          success: false,
          error: `Working directory is not a directory: ${workingDir}`,
        };
      }
    } catch {
      this.resetSlotIdle(slot);
      return { success: false, error: `Working directory does not exist: ${workingDir}` };
    }
    return null;
  }

  private async fetchInitPromptResult(
    context: { chatroomId: string; role: string },
    slot: AgentSlot
  ): Promise<
    | {
        ok: true;
        initialMessage: string;
        rolePrompt: string;
        promptSnapshotsEnabled: boolean;
      }
    | { ok: false; result: OperationResult }
  > {
    let initPromptResult;
    try {
      initPromptResult = await this.deps.backend.query(api.messages.getInitPrompt, {
        sessionId: this.deps.sessionId,
        chatroomId: context.chatroomId,
        role: context.role,
        convexUrl: this.deps.convexUrl,
      });
    } catch (e) {
      this.resetSlotIdle(slot);
      return {
        ok: false,
        result: { success: false, error: `Failed to fetch init prompt: ${(e as Error).message}` },
      };
    }

    if (!initPromptResult?.prompt) {
      this.resetSlotIdle(slot);
      return {
        ok: false,
        result: { success: false, error: 'Failed to fetch init prompt from backend' },
      };
    }

    return {
      ok: true,
      initialMessage: initPromptResult.initialMessage,
      rolePrompt: initPromptResult.rolePrompt,
      // Additive backend hint: a pre-feature deployment omits it and must receive no
      // capture traffic at all (prd R7).
      promptSnapshotsEnabled: initPromptResult.promptSnapshotsEnabled === true,
    };
  }

  /** The only backend capability capture needs: the existing client mutation surface. */
  private get promptRecordPort(): PromptRecordWritePort {
    return { mutation: (endpoint, args) => this.deps.backend.mutation(endpoint, args) };
  }

  /**
   * Bind one fresh observation context to this launch and return its sink. Called for every
   * launch, whether or not capture is advertised, so a replacement session can never see the
   * previous launch's system key; the sink is only attached to the spawn when capture is on.
   */
  private beginLaunchCapture(
    start: AuthorizedAgentStart,
    slot: AgentSlot
  ): { launch: LaunchObservation; onSystemPromptObserved: (o: SystemPromptObservation) => void } {
    const launch: LaunchObservation = { harness: start.configuration.agentHarness };
    this.launchObservations.set(slot, launch);
    return {
      launch,
      onSystemPromptObserved: (observation) => {
        try {
          const observed = createPromptRecordWriter({
            port: this.promptRecordPort,
            sessionId: this.deps.sessionId as SessionId,
            chatroomId: start.chatroomId as Id<'chatroom_rooms'>,
            role: start.role,
            // The adapter's dispatch time is the capture time, not the persistence time.
            now: () => observation.observedAt,
          }).observeSystemPrompt({
            body: observation.body,
            harness: start.configuration.agentHarness,
          });
          launch.systemKey = observed.systemKey;
          observed.observation.detach();
        } catch {
          // Passive capture (prd R7): a capture fault never changes spawn behaviour.
        }
      },
    };
  }

  private async spawnAgentForEnsureRunning(
    slot: AgentSlot,
    start: AuthorizedAgentStart,
    initPrompt: {
      initialMessage: string;
      rolePrompt: string;
      promptSnapshotsEnabled: boolean;
    }
  ): Promise<{ ok: true; spawnResult: SpawnResult } | { ok: false; result: OperationResult }> {
    const { configuration } = start;
    const service = this.deps.agentServices.get(configuration.agentHarness);
    if (!service) {
      this.resetSlotIdle(slot);
      return {
        ok: false,
        result: { success: false, error: `Unknown agent harness: ${configuration.agentHarness}` },
      };
    }

    let spawnResult: SpawnResult | undefined;
    const initialMessage = start.initPrompt ?? initPrompt.initialMessage;
    const systemPrompt = start.systemPrompt ?? initPrompt.rolePrompt;
    const { deferInitialTurn, prompt } = resolveNativeSpawnPolicy(
      configuration.agentHarness,
      initialMessage
    );
    // Always bind a fresh launch context; only publish the sink when capture is advertised.
    const capture = this.beginLaunchCapture(start, slot);
    try {
      spawnResult = await service.spawn({
        workingDir: configuration.workingDir,
        prompt,
        systemPrompt,
        model: configuration.model,
        context: {
          machineId: this.deps.machineId,
          chatroomId: start.chatroomId,
          role: start.role,
        },
        resolvedConvexUrl: this.deps.convexUrl,
        deferInitialTurn,
        ...(initPrompt.promptSnapshotsEnabled
          ? { onSystemPromptObserved: capture.onSystemPromptObserved }
          : {}),
      });
    } catch (e) {
      this.resetSlotIdle(slot);
      return {
        ok: false,
        result: { success: false, error: `Failed to spawn agent: ${(e as Error).message}` },
      };
    }

    return { ok: true, spawnResult };
  }

  private assignRunningSlotState(
    key: string,
    slot: AgentSlot,
    start: AuthorizedAgentStart,
    spawnResult: SpawnResult,
    wantResume: boolean,
    pid: number
  ): void {
    slot.state = AGENT_SLOT_STATE.RUNNING;
    slot.pid = pid;
    slot.harness = start.configuration.agentHarness;
    slot.harnessSessionId = spawnResult.harnessSessionId;
    slot.hasServedTurn = false;
    slot.model = start.configuration.model;
    slot.wantResume = wantResume;
    slot.workingDir = start.configuration.workingDir;
    slot.startedAt = this.deps.clock.now();
    slot.lastOutputAt = slot.startedAt;
    slot.pendingOperation = undefined;
    slot.recentLogLines = [];
    slot.providerUnavailableEmitted = false;
    this.notifyAgentPresenceChanged();
  }

  private emitSpawnedAgentUpdate(
    start: AuthorizedAgentStart,
    spawnResult: SpawnResult,
    pid: number
  ): Promise<void> {
    const { configuration } = start;
    void logDaemonAuditEvent(this.deps.logEvent, {
      type: 'agent.started',
      chatroomId: start.chatroomId,
      role: start.role,
      machineId: this.deps.machineId,
      agentHarness: configuration.agentHarness,
      model: configuration.model,
      workingDir: configuration.workingDir,
      pid,
      reason: start.reason,
      ...(spawnResult.harnessSessionId ? { harnessSessionId: spawnResult.harnessSessionId } : {}),
    }).catch((err: Error) => {
      console.log(`   ⚠️  Failed to record agent.started event: ${err.message}`);
    });

    const emittedAt = this.deps.clock.now();
    return Promise.resolve()
      .then(() =>
        this.deps.lifecycleOutbox.enqueue({
          kind: 'spawned',
          chatroomId: start.chatroomId,
          role: start.role,
          pid,
          configuration,
          reason: start.reason,
          ...(spawnResult.harnessSessionId
            ? { harnessSessionId: spawnResult.harnessSessionId }
            : {}),
          revisionKey: buildAgentLifecycleRevisionKey('spawned', {
            chatroomId: start.chatroomId,
            role: start.role,
            pid,
            emittedAt,
          }),
          emittedAt,
        })
      )
      .then(() => undefined)
      .catch((err: Error) =>
        console.log(`   ⚠️  Failed to enqueue agent spawned lifecycle fact: ${err.message}`)
      );
  }

  private registerSpawnCallbacks(
    slot: AgentSlot,
    start: AuthorizedAgentStart,
    spawnResult: SpawnResult,
    pid: number
  ): void {
    const { configuration } = start;
    if (spawnResult.onLogLine) {
      spawnResult.onLogLine((line) => {
        slot.lastOutputAt = this.deps.clock.now();
        const entry: AgentLogLine = { stream: 'stdout', message: line };
        appendRecentLogLine(slot, entry.message);
        this.deps.logSink?.write({
          timestamp: this.deps.clock.now(),
          level: 'info',
          source: `harness:${configuration.agentHarness}`,
          stream: entry.stream,
          message: entry.message,
          metadata: {
            chatroomId: start.chatroomId,
            role: start.role,
            pid,
            harness: configuration.agentHarness,
          },
        });
      });
    }
    spawnResult.onOutput(() => {
      slot.lastOutputAt = this.deps.clock.now();
    });

    spawnResult.onExit(({ code, signal }) => {
      const reconcileExit = async (): Promise<void> => {
        const currentSlot = [...this.slots.entries()].find(
          ([candidateKey, candidate]) =>
            candidateKey === agentKey(start.chatroomId, start.role, configuration.workingDir) &&
            candidate.pid === pid
        )?.[1];
        const hasUnresolvedNativeTurn =
          currentSlot?.pid === pid &&
          currentSlot.nativeTurnPhase === 'turn_in_flight' &&
          !this.typedCompletionSeenPids.has(pid);

        if (hasUnresolvedNativeTurn) {
          await this.runSerializedForAgent(
            {
              chatroomId: start.chatroomId,
              role: start.role,
              workingDir: configuration.workingDir,
            },
            () =>
              this.runHandleAgentEnd({
                chatroomId: start.chatroomId,
                role: start.role,
                workingDir: configuration.workingDir,
                pid,
                harness: configuration.agentHarness,
                completion: {
                  turnId: `${pid}:process-exit`,
                  status: 'process_exited',
                  source: 'agent-process-manager.process-exit',
                  error: signal
                    ? `process exited with signal ${signal}`
                    : `process exited with code ${code ?? 'unknown'}`,
                },
              })
          );
        }

        this.typedCompletionSeenPids.delete(pid);
        await this.handleExit({
          chatroomId: start.chatroomId,
          role: start.role,
          workingDir: configuration.workingDir,
          pid,
          code,
          signal,
        });
      };
      void reconcileExit().catch((error: unknown) => {
        console.warn(
          `[AgentProcessManager] process-exit reconciliation failed for ${start.role}@${start.chatroomId}: ${error instanceof Error ? error.message : String(error)}`
        );
      });
    });

    if (spawnResult.onTurnResult) {
      spawnResult.onTurnResult((completion) => {
        this.typedCompletionSeenPids.add(pid);
        void this.runSerializedForAgent(
          {
            chatroomId: start.chatroomId,
            role: start.role,
            workingDir: configuration.workingDir,
          },
          () =>
            this.runHandleAgentEnd({
              chatroomId: start.chatroomId,
              role: start.role,
              workingDir: configuration.workingDir,
              pid,
              harness: configuration.agentHarness,
              completion,
            })
        ).catch((error: unknown) => {
          console.warn(
            `[AgentProcessManager] typed turn-result handling failed for ${start.role}@${start.chatroomId}: ${error instanceof Error ? error.message : String(error)}`
          );
        });
      });
    } else if (spawnResult.onAgentEnd) {
      spawnResult.onAgentEnd(() => {
        void this.runSerializedForAgent(
          {
            chatroomId: start.chatroomId,
            role: start.role,
            workingDir: configuration.workingDir,
          },
          () =>
            this.runHandleAgentEnd({
              chatroomId: start.chatroomId,
              role: start.role,
              workingDir: configuration.workingDir,
              pid,
              harness: configuration.agentHarness,
            })
        ).catch((error: unknown) => {
          console.warn(
            `[AgentProcessManager] turn-end handling failed for ${start.role}@${start.chatroomId}: ${error instanceof Error ? error.message : String(error)}`
          );
        });
      });
    }

    wireTokenActivityReporting({
      chatroomId: start.chatroomId,
      role: start.role,
      spawnResult,
      now: () => this.deps.clock.now(),
      activityEmitter: spawnResult.activityEmitter,
      onTurnProgress: (event) => this.emitAgentTurnProgress(event),
    });
  }

  private async finalizeRunningSlot(
    key: string,
    slot: AgentSlot,
    start: AuthorizedAgentStart,
    spawnResult: SpawnResult,
    wantResume: boolean
  ): Promise<void> {
    const { pid } = spawnResult;

    this.assignRunningSlotState(key, slot, start, spawnResult, wantResume, pid);
    // Enqueue acknowledges the local durable write, never backend delivery.
    await this.emitSpawnedAgentUpdate(start, spawnResult, pid);

    try {
      await this.deps.persistence.persistAgentPid(
        this.deps.machineId,
        start.chatroomId,
        start.role,
        pid,
        start.configuration.agentHarness,
        start.configuration.workingDir
      );
    } catch {
      // Non-critical
    }

    this.registerSpawnCallbacks(slot, start, spawnResult, pid);
    setNativeTurnPhase(slot, defaultNativeTurnPhase());
    await this.emitNativeWaiting(start.chatroomId, start.role);
    for (const handler of this.agentStartedHandlers) {
      void handler({
        chatroomId: start.chatroomId,
        role: start.role,
        reason: start.reason,
      }).catch((error: unknown) => {
        console.warn(
          `[AgentProcessManager] native delivery after start failed for ${start.role}@${start.chatroomId}: ${error instanceof Error ? error.message : String(error)}`
        );
      });
    }
  }

  private async emitNativeWaiting(chatroomId: string, role: string): Promise<boolean> {
    return emitNativeWaitingAfterSpawn(
      {
        backend: this.deps.backend,
        sessionId: this.deps.sessionId,
        chatroomId,
        role,
        lifecycleOutbox: this.deps.lifecycleOutbox,
      },
      {
        onError: (err) => {
          console.log(`   ⚠️  Failed to emit native:waiting for ${role}: ${err.message}`);
        },
      }
    );
  }

  private async authorizeStart(
    opts: EnsureRunningOpts,
    mode: 'consume' | 'peek'
  ): Promise<{ ok: true; start: AuthorizedAgentStart } | { ok: false; result: OperationResult }> {
    const rateLimit = this.checkRateLimitGate(opts, mode);
    if (rateLimit) return { ok: false, result: rateLimit };

    const { agentHarness, model, workingDir, ...startOptions } = opts;
    const intent: LaunchIntent = {
      agentHarness,
      workingDir,
      ...(model === undefined ? {} : { model }),
    };
    const args = {
      sessionId: this.deps.sessionId as SessionId,
      machineId: this.deps.machineId,
      chatroomId: opts.chatroomId as Id<'chatroom_rooms'>,
      role: opts.role,
      reason: opts.reason,
      configuration: intent,
      ...(opts.taskId === undefined ? {} : { taskId: opts.taskId as Id<'chatroom_tasks'> }),
    } satisfies FunctionArgs<typeof api.machines.authorizeAgentStart>;
    let authorization: FunctionReturnType<typeof api.machines.authorizeAgentStart>;
    try {
      authorization = await this.deps.backend.mutation(api.machines.authorizeAgentStart, args);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        result: { success: false, error: `authorization_unavailable: ${message}` },
      };
    }
    if (!authorization.allowed) {
      return { ok: false, result: { success: false, error: authorization.reason } };
    }
    // Fail closed against an older backend that admits a configured launch
    // without naming the exact snapshot it authorized.
    if (!('binding' in authorization) || authorization.binding === undefined) {
      return { ok: false, result: { success: false, error: 'launch_binding_unavailable' } };
    }
    const configuration: AgentLaunchConfiguration = { ...intent, binding: authorization.binding };
    const start: AuthorizedAgentStart = { ...startOptions, configuration };
    return { ok: true, start };
  }

  private async launchAuthorizedStart(
    key: string,
    slot: AgentSlot,
    start: AuthorizedAgentStart
  ): Promise<OperationResult> {
    const { configuration, wantResume } = start;

    console.log(
      `[AgentProcessManager] harness start: role=${start.role} harness=${configuration.agentHarness} wantResume=${wantResume} reason=${start.reason}`
    );

    try {
      const workingDirGate = await this.validateWorkingDirGate(start, slot);
      if (workingDirGate) return workingDirGate;

      const initPrompt = await this.fetchInitPromptResult(
        { chatroomId: start.chatroomId, role: start.role },
        slot
      );
      if (!initPrompt.ok) return initPrompt.result;

      // Last async boundary before launch: a room stop fence acquired while this
      // spawn was preparing must not be crossed. The admitted operation is
      // drained by the stop, and the recheck here is the final gate.
      if (isChatroomStopScopeActive(start.chatroomId)) {
        this.resetSlotIdle(slot);
        return { success: false, error: 'stop_in_progress' };
      }

      const spawn = await this.spawnAgentForEnsureRunning(slot, start, initPrompt);
      if (!spawn.ok) return spawn.result;

      await this.finalizeRunningSlot(key, slot, start, spawn.spawnResult, wantResume);
      return {
        success: true,
        pid: spawn.spawnResult.pid,
        disposition: AGENT_START_DISPOSITION.STARTED,
      };
    } catch (e) {
      this.resetSlotIdle(slot);
      return { success: false, error: `Unexpected error: ${(e as Error).message}` };
    }
  }

  private async killProcessWithFallback(pid: number): Promise<void> {
    try {
      this.deps.processes.kill(-pid, 'SIGTERM');
    } catch {
      // Process may already be dead
    }

    let dead = false;
    for (let i = 0; i < 20; i++) {
      await this.deps.clock.delay(500);
      if (!isProcessAlive(this.deps.processes.kill, pid)) {
        dead = true;
        break;
      }
    }

    if (!dead) {
      try {
        this.deps.processes.kill(-pid, 'SIGKILL');
      } catch {
        // Already dead
      }

      for (let i = 0; i < 10; i++) {
        await this.deps.clock.delay(500);
        if (!isProcessAlive(this.deps.processes.kill, pid)) {
          break;
        }
      }
    }

    for (const svc of this.deps.agentServices.values()) {
      svc.untrack(pid);
    }
  }

  private resetSlotAfterStop(slot: AgentSlot): void {
    slot.state = AGENT_SLOT_STATE.IDLE;
    slot.pid = undefined;
    slot.startedAt = undefined;
    slot.pendingOperation = undefined;
    slot.stoppingSince = undefined;
    slot.hasServedTurn = undefined;
    this.notifyAgentPresenceChanged();
  }

  private async forceClearStuckStoppingSlot(
    key: string,
    slot: AgentSlot,
    chatroomId: string,
    role: string,
    reason: 'daemon.stop_timeout',
    clearStopIntent = false
  ): Promise<void> {
    const pid = slot.pid;
    const harness = slot.harness;
    const durationMs = slot.stoppingSince
      ? this.deps.clock.now() - slot.stoppingSince
      : STOPPING_TIMEOUT_MS;

    this.bumpStopGeneration(slot);
    this.clearSlotRuntimeState(slot);
    // Clear the expired intent in the same synchronous transition as the slot.
    // Doing this after awaited cleanup could erase a newer stop request.
    if (clearStopIntent) {
      this.clearStopIntent(slot);
    }

    void logDaemonAuditEvent(this.deps.logEvent, {
      type: 'agent.stopTimeout',
      chatroomId,
      role,
      machineId: this.deps.machineId,
      pid,
      durationMs,
    }).catch((err: Error) => {
      console.log(`   ⚠️  Failed to emit agent.stopTimeout event: ${err.message}`);
    });

    if (pid) {
      try {
        this.deps.processes.kill(-pid, 'SIGKILL');
      } catch {
        // already dead
      }
      const exitArgs = {
        sessionId: this.deps.sessionId,
        machineId: this.deps.machineId,
        chatroomId,
        role,
        pid,
        stopReason: reason,
        exitCode: undefined as number | undefined,
        signal: 'SIGKILL' as const,
        agentHarness: harness,
        workingDir: slot.workingDir,
      };
      this.recordAgentExit(role, exitArgs, 'Failed to record stop-timeout exit');
    }
    await this.clearAgentPidQuietly(chatroomId, role, slot.workingDir);
  }

  private async doStop(
    key: string,
    slot: AgentSlot,
    pid: number,
    opts: StopOpts,
    stopGeneration: number
  ): Promise<OperationResult> {
    try {
      const harness = slot.harness;

      if (!harness) {
        await this.killProcessWithFallback(pid);
        if (isProcessAlive(this.deps.processes.kill, pid)) return { success: false };
      } else {
        await runConfirmedStop({
          deps: {
            machineId: this.deps.machineId,
            sessionId: this.deps.sessionId,
            agentServices: this.deps.agentServices,
            processes: this.deps.processes,
            lifecycleOutbox: {
              // The stop owns the exited fact only while the slot still holds this pid. After a
              // force-clear (stuck stop), the slot already emitted it. A late fact would double-project.
              enqueue: (fact) => {
                if (slot.pid === pid) return this.deps.lifecycleOutbox.enqueue(fact);
                console.log(
                  `[AgentProcessManager] dropped late exited fact for pid ${pid} (slot already cleared)`
                );
                return Promise.resolve({ success: true } as const);
              },
            },
            logEvent: this.deps.logEvent,
            clock: this.deps.clock,
            killProcessWithFallback: this.killProcessWithFallback.bind(this),
          },
          target: buildStopTargetDescriptor({
            machineId: this.deps.machineId,
            chatroomId: opts.chatroomId,
            role: opts.role,
            pid,
            agentHarness: harness,
            workingDir: opts.workingDir,
          }),
          reason: opts.reason as AgentStopReason,
        });
      }
    } catch (error) {
      if (error instanceof AgentStopError) {
        console.log(`   ⚠️  stop failed (${error.code}): ${error.message}`);
        return { success: false };
      }
      return { success: false };
    }

    if (slot.stopGeneration !== stopGeneration) {
      return { success: true };
    }

    this.resetSlotAfterStop(slot);
    try {
      await this.deps.persistence.clearAgentPid(
        this.deps.machineId,
        opts.chatroomId,
        opts.role,
        opts.workingDir
      );
    } catch {
      // Non-critical
    }

    return { success: true };
  }
}
