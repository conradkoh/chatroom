// fallow-ignore-file complexity
/**
 * AgentProcessExit — exit handling for the agent process manager.
 *
 * Owns: the exit bracket (slot reset, exited fact, pid clear), turn-end
 * resolution and provider-unavailable classification, the agent.exited audit
 * retry queue, and the liveness sweep that reaps processes that died without an
 * onExit callback.
 */
import { Cause, Data, Effect } from 'effect';

import type { AgentProcessStop } from './agent-process-stop.js';
import type { AgentSlot, AgentSlotRegistry } from './agent-slot-registry.js';
import { isProcessAlive } from '../../../../infrastructure/deps/process.js';
import type { AgentHarness } from '../../../../infrastructure/machine/types.js';
import {
  AgentLifecycleService,
  type HandleExitOpts,
} from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-types.js';
import {
  buildAgentStatusFact,
  buildExitedLifecycleFact,
} from '../../../domain/entities/agent-lifecycle-fact.js';
import type { AgentExitAuditArgs } from '../../../domain/entities/agent-lifecycle-fact.js';
import type { AgentTurnEndedEvent } from '../../../domain/entities/agent-process.js';
import { AGENT_SLOT_STATE, agentKey, parseAgentKey } from '../../../domain/entities/agent-slot.js';
import { resolveStopReason, type StopReason } from '../../../domain/entities/stop-reason.js';
import {
  defaultNativeTurnPhase,
  setNativeTurnPhase,
} from '../../../domain/usecase/native-turn-phase.js';
import { logDaemonAuditEvent } from '../../../infrastructure/event-stream/daemon-event-emitter.js';
import {
  classifyProviderErrorFromLogs,
  hasHarnessOutputStalled,
} from '../../../infrastructure/local/harness/classify-provider-error.js';
import type { TurnCompletionResult } from '../../../infrastructure/local/harness/services/turn-completion.js';

/** The liveness reap handler rejected for one running slot. */
class LivenessReapError extends Data.TaggedError('LivenessReapError')<{
  readonly cause: unknown;
}> {}

/** Force-clearing one timed-out stopping slot rejected. */
class StoppingReapError extends Data.TaggedError('StoppingReapError')<{
  readonly cause: unknown;
}> {}

/** Persisted agent pid cleanup rejected. */
class ExitPidClearError extends Data.TaggedError('ExitPidClearError')<{
  readonly cause: unknown;
}> {}

/** Enqueueing the provider-unavailable status fact rejected. */
class ProviderUnavailableFactError extends Data.TaggedError('ProviderUnavailableFactError')<{
  readonly cause: unknown;
}> {}

/** Recording the agent.exited audit event rejected. */
class ExitAuditError extends Data.TaggedError('ExitAuditError')<{
  readonly cause: unknown;
}> {}

/** Enqueueing the exited lifecycle fact rejected. */
class ExitFactEnqueueError extends Data.TaggedError('ExitFactEnqueueError')<{
  readonly cause: unknown;
}> {}

/** Retrying a queued agent.exited audit event rejected. */
class ExitRetryAuditError extends Data.TaggedError('ExitRetryAuditError')<{
  readonly cause: unknown;
}> {}

/** The lifecycle service exited the slot with an error. */
class LifecycleExitError extends Data.TaggedError('LifecycleExitError')<{
  readonly cause: unknown;
}> {}

/** Formats a caught value for the manager's log lines. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Waits for a background promise to settle; its outcome is deliberately ignored. */
function settleQuietly(promise: Promise<unknown>): Promise<void> {
  return Effect.runPromise(
    Effect.tryPromise({
      try: () => promise,
      catch: (cause) => new LifecycleExitError({ cause }),
    }).pipe(
      Effect.catchCause(() => Effect.void),
      Effect.asVoid
    )
  );
}

/** Interval (ms) between retry attempts for failed agent exit events. */
const AGENT_EXIT_RETRY_INTERVAL_MS = 10_000;

/** Interval between liveness sweeps that reap running agents whose process died without onExit. */
export const AGENT_LIVENESS_SWEEP_INTERVAL_MS = 10_000;

/** Arguments for a queued agent.exited log event that failed and needs retry. */
export interface RetryQueueItem {
  role: string;
  args: AgentExitAuditArgs;
}

export interface ExitContext {
  harness: AgentHarness | undefined;
  model: string | undefined;
  workingDir: string | undefined;
  harnessSessionId: string | undefined;
  recentLogLines: string[] | undefined;
  stopReason: StopReason;
  terminalProviderFailureHandled: boolean;
}

export interface AgentHandleEndOpts {
  chatroomId: string;
  role: string;
  workingDir?: string | undefined;
  pid: number;
  harness: AgentHarness;
  completion?: TurnCompletionResult;
}

export class AgentProcessExit {
  /** Queue of failed agent.exited log events awaiting retry. */
  private readonly exitRetryQueue: RetryQueueItem[] = [];
  /** Active retry interval timer handle, or null if queue is empty. */
  private exitRetryTimer: ReturnType<typeof setInterval> | null = null;
  /** Periodic liveness sweep handle, or null when the sweep is not running. */
  private livenessSweepTimer: ReturnType<typeof setInterval> | null = null;
  private stop!: AgentProcessStop;
  private reapHandler: () => Promise<number> = () => this.reapDeadAgentProcesses();
  private exitHandler: (opts: HandleExitOpts) => Promise<void> = (opts) => this.handleExit(opts);

  constructor(private readonly registry: AgentSlotRegistry) {}

  /** Wire the stop module after it is constructed; the stop path records exits here. */
  bindStop(stop: AgentProcessStop): void {
    this.stop = stop;
  }

  /**
   * Route the sweep timer and the reap's exit step through the manager facade, so the
   * public manager methods observe them exactly as they did before the module split.
   */
  bindRuntime(handlers: {
    reapDeadAgentProcesses: () => Promise<number>;
    handleExit: (opts: HandleExitOpts) => Promise<void>;
  }): void {
    this.reapHandler = handlers.reapDeadAgentProcesses;
    this.exitHandler = handlers.handleExit;
  }

  private get deps() {
    return this.registry.deps;
  }

  // ── Liveness sweep ───────────────────────────────────────────────────────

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
    return Effect.runPromise(this.reapDeadAgentProcessesEffect());
  }

  private reapDeadAgentProcessesEffect(): Effect.Effect<number> {
    const self = this;
    return Effect.gen(function* () {
      let reaped = 0;
      for (const [key, slot] of [...self.registry.slots]) {
        if (slot.state !== AGENT_SLOT_STATE.RUNNING || slot.pid === undefined) continue;
        const pid = slot.pid;
        if (isProcessAlive(self.deps.processes.kill, pid)) continue;

        const identity = parseAgentKey(key);
        // The key carries the workingDir the slot was registered under. Pass it so handleExit finds
        // this exact slot instead of guessing among several workingDirs for the same role.
        const workingDir = identity.workingDir ?? slot.workingDir;
        const exit = yield* Effect.tryPromise({
          try: () =>
            self.exitHandler({
              chatroomId: identity.chatroomId,
              role: identity.role,
              workingDir,
              pid,
              code: null,
              signal: null,
            }),
          catch: (cause) => new LivenessReapError({ cause }),
        }).pipe(Effect.exit);
        if (exit._tag === 'Failure') {
          const error = Cause.squash(exit.cause);
          const detail = error instanceof LivenessReapError ? error.cause : error;
          yield* Effect.sync(() =>
            console.warn(
              `[AgentProcessManager] liveness reap failed for ${identity.role}@${identity.chatroomId}: ${errorMessage(detail)}`
            )
          );
          continue;
        }
        if (slot.state !== AGENT_SLOT_STATE.RUNNING || slot.pid !== pid) reaped++;
      }
      reaped += yield* self.reapStoppingSlotsWithDeadPidsEffect();
      self.registry.notifyAgentPresenceChanged();
      return reaped;
    });
  }

  /**
   * Clears stopping slots whose process is gone and whose stop has timed out. Called by the sweep.
   *
   * Exactly-once: `forceClearStuckStoppingSlot` clears `slot.pid` before its first await. A stop that
   * resolves later sees the cleared pid and drops its exited fact (see `doStop`). Ownership is
   * re-checked with no await between the liveness read and the call.
   */
  private reapStoppingSlotsWithDeadPidsEffect(): Effect.Effect<number> {
    const self = this;
    return Effect.gen(function* () {
      let reaped = 0;
      for (const [key, slot] of [...self.registry.slots]) {
        const pid = slot.pid;
        if (slot.state !== AGENT_SLOT_STATE.STOPPING || pid === undefined) continue;
        if (isProcessAlive(self.deps.processes.kill, pid) || !self.stop.isStopTimedOut(slot))
          continue;
        const identity = parseAgentKey(key);
        const cleared = yield* Effect.tryPromise({
          try: async () => {
            if (slot.state !== AGENT_SLOT_STATE.STOPPING || slot.pid !== pid) return false;
            await self.stop.forceClearStuckStoppingSlot(
              key,
              slot,
              identity.chatroomId,
              identity.role,
              'daemon.stop_timeout'
            );
            return true;
          },
          catch: (cause) => new StoppingReapError({ cause }),
        }).pipe(Effect.exit);
        if (cleared._tag === 'Failure') {
          const error = Cause.squash(cleared.cause);
          const detail = error instanceof StoppingReapError ? error.cause : error;
          yield* Effect.sync(() =>
            console.warn(
              `[AgentProcessManager] stopping reap failed for ${identity.role}@${identity.chatroomId}: ${errorMessage(detail)}`
            )
          );
          continue;
        }
        if (!cleared.value) continue;
        reaped++;
        yield* Effect.sync(() =>
          console.warn(
            `[AgentProcessManager] ⚠️ Reaped stopping slot with dead pid ${pid} for ${identity.role}@${identity.chatroomId}`
          )
        );
      }
      return reaped;
    });
  }

  /**
   * Starts the periodic liveness sweep. Idempotent. The timer is unref'd so it never keeps the
   * daemon alive. Only the daemon runtime starts it; stop() and reset() never do.
   */
  startLivenessSweep(intervalMs = AGENT_LIVENESS_SWEEP_INTERVAL_MS): void {
    if (this.livenessSweepTimer !== null) return;
    this.livenessSweepTimer = setInterval(() => {
      void this.reapHandler();
    }, intervalMs);
    this.livenessSweepTimer.unref?.();
  }

  /** Stops the periodic liveness sweep. Idempotent. */
  stopLivenessSweep(): void {
    if (this.livenessSweepTimer === null) return;
    clearInterval(this.livenessSweepTimer);
    this.livenessSweepTimer = null;
  }

  // ── Turn end ─────────────────────────────────────────────────────────────

  // fallow-ignore-next-line complexity
  async runHandleAgentEnd(opts: AgentHandleEndOpts): Promise<void> {
    const slot = [...this.registry.slots.entries()].find(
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

    this.registry.updateSlotsMirror(opts.chatroomId, opts.role, {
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

    const turnSequence = this.registry.nextAgentTurnEndedSequence();
    const event: AgentTurnEndedEvent = {
      chatroomId: opts.chatroomId,
      role: opts.role,
      pid: opts.pid,
      harness: opts.harness,
      slot,
      eventId: `${opts.pid}:${turnSequence}`,
      completion: opts.completion ?? {
        turnId: `${opts.pid}:${turnSequence}`,
        status: 'completed',
        source: 'agent-process-manager.agent-end',
      },
    };
    const dispositions = await Promise.all(
      [...this.registry.turnEndedHandlers()].map((handler) => handler(event))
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

  // ── Exit bracket ─────────────────────────────────────────────────────────

  async handleExit(opts: HandleExitOpts): Promise<void> {
    await Effect.runPromise(this.handleExitEffect(opts));
  }

  private handleExitEffect(opts: HandleExitOpts): Effect.Effect<void> {
    const self = this;
    return Effect.gen(function* () {
      const slot = self.registry.getSlotFromMirror(opts.chatroomId, opts.role, opts.workingDir);
      if (!slot || slot.pid !== opts.pid || slot.state === AGENT_SLOT_STATE.STOPPING) {
        return;
      }

      if (slot.stopRequested && slot.expectedStopPid === opts.pid) {
        return;
      }

      const stopReason: StopReason = resolveStopReason(opts.code, opts.signal);

      const ctx = self.captureExitContext(slot, opts, stopReason);
      yield* Effect.sync(() => {
        setNativeTurnPhase(slot, defaultNativeTurnPhase());
        self.maybeEmitProviderUnavailable(opts.chatroomId, opts.role, slot);
        self.notifySessionLost(opts, ctx);
      });

      const lifecyclePromise = self.registry.lifecycle.runPromise(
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
      // Lifecycle error — exit bookkeeping has already been recorded.
      void settleQuietly(lifecyclePromise);

      yield* Effect.sync(() => {
        self.resetSlotAfterExit(slot);
        void self.emitExitEvent(slot, opts, ctx);
      });
      yield* Effect.tryPromise({
        try: () =>
          self.deps.persistence.clearAgentPid(
            self.deps.machineId,
            opts.chatroomId,
            opts.role,
            slot.workingDir
          ),
        catch: (cause) => new ExitPidClearError({ cause }),
      }).pipe(Effect.catchCause(() => Effect.void));
      yield* Effect.sync(() => self.untrackAllServices(opts.pid));
    });
  }

  /** Notify session-loss subscribers; kept on the registry so the call site owns the registry contract. */
  private notifySessionLost(opts: HandleExitOpts, ctx: ExitContext): void {
    this.registry.notifyAgentSessionLost({
      chatroomId: opts.chatroomId,
      role: opts.role,
      pid: opts.pid,
      ...(ctx.harnessSessionId ? { harnessSessionId: ctx.harnessSessionId } : {}),
    });
  }

  /** Reset the exited slot through the registry mirror. */
  private resetSlotAfterExit(slot: AgentSlot): void {
    this.registry.resetSlotAfterExit(slot);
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
    void Effect.runPromise(
      Effect.tryPromise({
        try: () =>
          this.deps.lifecycleOutbox.enqueue(
            buildAgentStatusFact({
              chatroomId,
              role,
              status: 'error',
              errorSource: 'runtime',
              errorCode: classification.reason,
              errorMessage: `${classification.message}${slot.model ? ` (model: ${slot.model})` : ''}`,
              emittedAt: this.deps.clock.now(),
            })
          ),
        catch: (cause) => new ProviderUnavailableFactError({ cause }),
      }).pipe(Effect.catchCause(() => Effect.void))
    );
  }

  // ── Exit audit and retry queue ───────────────────────────────────────────

  recordAgentExit(role: string, exitArgs: AgentExitAuditArgs, failureLog: string): Promise<void> {
    void Effect.runPromise(
      Effect.tryPromise({
        try: () => logDaemonAuditEvent(this.deps.logEvent, { type: 'agent.exited', ...exitArgs }),
        catch: (cause) => new ExitAuditError({ cause }),
      }).pipe(
        Effect.catchCause((cause) => {
          const error = Cause.squash(cause);
          const detail = error instanceof ExitAuditError ? error.cause : error;
          return Effect.sync(() => {
            console.log(`   ⚠️  ${failureLog}: ${errorMessage(detail)}`);
            this.queueExitRetry({ role, args: exitArgs });
          });
        })
      )
    );
    const emittedAt = this.deps.clock.now();
    return Effect.runPromise(
      Effect.tryPromise({
        try: async () => {
          await this.deps.lifecycleOutbox.enqueue(buildExitedLifecycleFact(exitArgs, emittedAt));
        },
        catch: (cause) => new ExitFactEnqueueError({ cause }),
      }).pipe(
        Effect.catchCause((cause) => {
          const error = Cause.squash(cause);
          const detail = error instanceof ExitFactEnqueueError ? error.cause : error;
          return Effect.sync(() =>
            console.log(
              `   ⚠️  Failed to enqueue agent exited lifecycle fact: ${errorMessage(detail)}`
            )
          );
        })
      )
    );
  }

  async clearAgentPidQuietly(chatroomId: string, role: string, workingDir?: string): Promise<void> {
    await Effect.runPromise(
      Effect.tryPromise({
        try: () =>
          this.deps.persistence.clearAgentPid(this.deps.machineId, chatroomId, role, workingDir),
        catch: (cause) => new ExitPidClearError({ cause }),
      }).pipe(Effect.catchCause(() => Effect.void))
    );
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
    await Effect.runPromise(this.drainExitRetryQueueEffect());
  }

  private drainExitRetryQueueEffect(): Effect.Effect<void> {
    const self = this;
    return Effect.gen(function* () {
      if (self.exitRetryQueue.length === 0) {
        self.stopExitRetryTimer();
        return;
      }

      console.log(
        `[AgentProcessManager] Retrying ${self.exitRetryQueue.length} pending agent exit event(s)...`
      );

      // Iterate in reverse so splice by index is safe
      for (let i = self.exitRetryQueue.length - 1; i >= 0; i--) {
        const item = self.exitRetryQueue[i];
        const logged = yield* Effect.tryPromise({
          try: () =>
            logDaemonAuditEvent(self.deps.logEvent, { type: 'agent.exited', ...item.args }),
          catch: (cause) => new ExitRetryAuditError({ cause }),
        }).pipe(Effect.result);
        if (logged._tag === 'Success') {
          self.exitRetryQueue.splice(i, 1);
          console.log(
            `[AgentProcessManager] ✅ Successfully retried agent exit event for ${item.role}`
          );
        }
        // A failed retry stays in the queue for the next cycle.
      }

      if (self.exitRetryQueue.length === 0) {
        self.stopExitRetryTimer();
      }
    });
  }

  private stopExitRetryTimer(): void {
    if (this.exitRetryTimer !== null) {
      clearInterval(this.exitRetryTimer);
      this.exitRetryTimer = null;
    }
  }

  /** Drop queued exit retries that match one reset scope and stop the timer when the queue empties. */
  removeExitRetryItems(matches: (item: RetryQueueItem) => boolean): void {
    for (let i = this.exitRetryQueue.length - 1; i >= 0; i--) {
      const item = this.exitRetryQueue[i];
      if (item && matches(item)) this.exitRetryQueue.splice(i, 1);
    }
    if (this.exitRetryQueue.length === 0) this.stopExitRetryTimer();
  }

  getExitRetryQueueForDebug(chatroomId?: string): { chatroomId: string; role: string }[] {
    return this.exitRetryQueue
      .filter(({ args }) => chatroomId === undefined || args.chatroomId === chatroomId)
      .map(({ args, role }) => ({ chatroomId: args.chatroomId, role }));
  }
}
