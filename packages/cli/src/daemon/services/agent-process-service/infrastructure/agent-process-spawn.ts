// fallow-ignore-file complexity
/**
 * AgentProcessSpawn — start handling for the agent process manager.
 *
 * Owns: start admission and authorization, rate-limit and working-directory
 * gates, the init-prompt fetch, spawn and its callbacks, the running-slot
 * transition, and the kill-before-spawn cleanup.
 */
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
import { Cause, Data, Effect } from 'effect';

import type { AgentProcessExit } from './agent-process-exit.js';
import type { AgentProcessStop } from './agent-process-stop.js';
import {
  STOPPING_TIMEOUT_MS,
  type AgentSlot,
  type AgentSlotRegistry,
  type LaunchObservation,
} from './agent-slot-registry.js';
import { isChatroomStopScopeActive } from './execute-stop-targets-adapter.js';
import {
  emitNativeWaitingAfterSpawn,
  wireTokenActivityReporting,
} from './native-spawn-presence.js';
import { api, type Id } from '../../../../api.js';
import {
  createPromptRecordWriter,
  type PromptRecordWritePort,
} from '../../../../infrastructure/convex/prompt-record-writer.js';
import { isProcessAlive } from '../../../../infrastructure/deps/process.js';
import {
  type EnsureRunningOpts,
  type OperationResult,
} from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-types.js';
import { buildAgentLifecycleRevisionKey } from '../../../domain/entities/agent-lifecycle-fact.js';
import {
  AGENT_SLOT_STATE,
  AGENT_START_DISPOSITION,
  agentKey,
  isAgentSlotStarted,
} from '../../../domain/entities/agent-slot.js';
import { appendRecentLogLine } from '../../../domain/usecase/append-recent-log-line.js';
import {
  defaultNativeTurnPhase,
  setNativeTurnPhase,
} from '../../../domain/usecase/native-turn-phase.js';
import { resolveNativeSpawnPolicy } from '../../../domain/usecase/resolve-native-spawn-policy.js';
import { logDaemonAuditEvent } from '../../../infrastructure/event-stream/daemon-event-emitter.js';
import type {
  AcceptedDeliveryObservation,
  AgentLogLine,
  DeliveryObservedCallback,
  SpawnResult,
  SystemPromptObservation,
} from '../../../infrastructure/local/harness/services/remote-agent-service.js';
import type { TurnCompletionResult } from '../../../infrastructure/local/harness/services/turn-completion.js';
import type { AgentStartProbe } from '../service/ports/agent-process-lifecycle.js';

/**
 * The authorized launch plus the surrounding start context. The harness, model
 * and directory are read from `configuration` so the values admitted by
 * authorization are the ones spawned, persisted and projected.
 */
type AuthorizedAgentStart = Omit<EnsureRunningOpts, keyof LaunchIntent> & {
  readonly configuration: AgentLaunchConfiguration;
};

type StartAdmission =
  | { readonly ok: true; readonly start: AuthorizedAgentStart }
  | { readonly ok: false; readonly result: OperationResult };

type InitPromptData = {
  initialMessage: string;
  rolePrompt: string;
  promptSnapshotsEnabled: boolean;
};

type InitPromptOutcome =
  | ({ readonly ok: true } & InitPromptData)
  | { readonly ok: false; readonly result: OperationResult };

type SpawnOutcome =
  | { readonly ok: true; readonly spawnResult: SpawnResult }
  | { readonly ok: false; readonly result: OperationResult };

/** The authorizeAgentStart backend mutation rejected. */
class StartAuthorizationRequestError extends Data.TaggedError('StartAuthorizationRequestError')<{
  readonly cause: unknown;
}> {}

/** Recording the refused-start audit event rejected. */
class StartRefusedAuditError extends Data.TaggedError('StartRefusedAuditError')<{
  readonly cause: unknown;
}> {}

/** Listing persisted agent entries rejected during pre-spawn cleanup. */
class PersistedAgentEntriesError extends Data.TaggedError('PersistedAgentEntriesError')<{
  readonly cause: unknown;
}> {}

/** Clearing a dead persisted pid rejected during pre-spawn cleanup. */
class AgentPidClearError extends Data.TaggedError('AgentPidClearError')<{
  readonly cause: unknown;
}> {}

/** Restoring presence after an authorization failure threw. */
class PresenceNotifyError extends Data.TaggedError('PresenceNotifyError')<{
  readonly cause: unknown;
}> {}

/** The working-directory stat call rejected. */
class WorkingDirStatError extends Data.TaggedError('WorkingDirStatError')<{
  readonly cause: unknown;
}> {}

/** The init-prompt backend query rejected. */
class InitPromptFetchError extends Data.TaggedError('InitPromptFetchError')<{
  readonly cause: unknown;
}> {}

/** Passive capture threw while observing a launch or a delivery. */
class PassiveCaptureError extends Data.TaggedError('PassiveCaptureError')<{
  readonly cause: unknown;
}> {}

/** The harness spawn call rejected. */
class AgentSpawnError extends Data.TaggedError('AgentSpawnError')<{
  readonly cause: unknown;
}> {}

/** Recording the agent.started audit event rejected. */
class StartedAuditError extends Data.TaggedError('StartedAuditError')<{
  readonly cause: unknown;
}> {}

/** Enqueueing the spawned lifecycle fact rejected. */
class SpawnedFactEnqueueError extends Data.TaggedError('SpawnedFactEnqueueError')<{
  readonly cause: unknown;
}> {}

/** Persisting the spawned pid rejected during slot finalization. */
class AgentPidPersistError extends Data.TaggedError('AgentPidPersistError')<{
  readonly cause: unknown;
}> {}

/** No live agent slot can accept a resumed turn. */
class AgentNotRunningError extends Data.TaggedError('AgentNotRunningError')<{
  readonly message: string;
}> {}

/** The running slot's harness has no resumeTurn capability. */
class ResumeTurnUnsupportedError extends Data.TaggedError('ResumeTurnUnsupportedError')<{
  readonly message: string;
}> {}

/** The harness resumeTurn call rejected. */
class TurnResumeError extends Data.TaggedError('TurnResumeError')<{
  readonly cause: unknown;
  readonly message: string;
}> {}

/** A spawn callback's serialized agent-end operation failed. */
class AgentEndCallbackError extends Data.TaggedError('AgentEndCallbackError')<{
  readonly cause: unknown;
}> {}

type ResumeTurnFailure = AgentNotRunningError | ResumeTurnUnsupportedError | TurnResumeError;

/** Formats a caught value for the authorization error text. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class AgentProcessSpawn {
  /**
   * Passive-capture context of the current launch per slot object. Deliberately a WeakMap
   * keyed by the slot instance and never a field on `AgentSlot`: nothing here may appear in
   * the slot mirror or the debug/serialized projection, and a replacement session cannot
   * read a previous launch's context (design `### Exact native boundary`).
   */
  private readonly launchObservations = new WeakMap<AgentSlot, LaunchObservation>();

  constructor(
    private readonly registry: AgentSlotRegistry,
    private readonly exit: AgentProcessExit,
    private readonly stop: AgentProcessStop
  ) {}

  private get deps() {
    return this.registry.deps;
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
    const result = await Effect.runPromise(this.authorizeStartEffect(opts, 'peek'));
    if (result.ok) return { ok: true };
    await Effect.runPromise(
      this.emitStartRefusedEffect(opts, result.result.error ?? 'start_rejected')
    );
    return result;
  }

  async ensureRunning(opts: EnsureRunningOpts): Promise<OperationResult> {
    if (isChatroomStopScopeActive(opts.chatroomId)) {
      return { success: false, error: 'stop_in_progress' };
    }
    const resolved = this.registry.resolveSlotEntry(opts.chatroomId, opts.role, opts.workingDir);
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
    const slot = resolved?.slot ?? this.registry.getOrCreateSlot(key);
    // Explicit start supersedes a stop intent even when it joins an in-flight start.
    if (isExplicitDaemonStart(opts.reason)) {
      this.registry.clearStopIntent(slot);
    }
    if (slot.startOperation) {
      return this.joinInFlightStart(slot, opts);
    }
    if (isExplicitDaemonStart(opts.reason)) {
      this.registry.bumpStopGeneration(slot);
    } else if (slot.stopRequested) {
      return { success: false, error: 'stop_requested' };
    }
    // Stale slot — process died without onExit; reset before kill/spawn
    if (
      slot.state === AGENT_SLOT_STATE.RUNNING &&
      slot.pid &&
      !isProcessAlive(this.deps.processes.kill, slot.pid)
    ) {
      this.registry.clearSlotRuntimeState(slot);
    }

    if (
      slot.state === AGENT_SLOT_STATE.STOPPING &&
      (slot.stoppingSince === undefined ||
        this.deps.clock.now() - slot.stoppingSince >= STOPPING_TIMEOUT_MS)
    ) {
      await this.stop.forceClearStuckStoppingSlot(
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

    const operation = Effect.runPromise(this.executeEnsureRunningEffect(key, slot, opts));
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
    await Effect.runPromise(this.resumeTurnForSlotEffect(args));
  }

  private resumeTurnForSlotEffect(args: {
    chatroomId: string;
    role: string;
    prompt: string;
    workingDir?: string | undefined;
    onAcceptedDelivery?: ((observation: AcceptedDeliveryObservation) => void) | undefined;
  }): Effect.Effect<void, ResumeTurnFailure> {
    const manager = this;
    return Effect.gen(function* () {
      const slot = manager.registry.getSlotFromMirror(args.chatroomId, args.role, args.workingDir);
      if (!slot?.pid || !slot.harness) {
        return yield* Effect.fail(
          new AgentNotRunningError({
            message: `No running agent for ${args.role}@${args.chatroomId}`,
          })
        );
      }
      const pid = slot.pid;
      const harness = slot.harness;
      const service = manager.deps.agentServices.get(harness);
      const resumeTurn = service?.resumeTurn;
      if (!service || !resumeTurn) {
        return yield* Effect.fail(
          new ResumeTurnUnsupportedError({
            message: `Harness ${harness} does not support resumeTurn`,
          })
        );
      }
      // Freeze the launch that issues this turn: an immediate stop, respawn or handoff must
      // not re-point the observation at a replacement session.
      const launch = manager.launchObservations.get(slot);
      const onAcceptedDelivery = args.onAcceptedDelivery;
      const adapterCallback: DeliveryObservedCallback | undefined =
        onAcceptedDelivery === undefined
          ? undefined
          : (observed) => {
              // Passive capture: an observer fault never changes turn dispatch.
              Effect.runSyncExit(
                Effect.try({
                  try: () =>
                    onAcceptedDelivery({
                      text: observed.text,
                      observedAt: observed.observedAt,
                      // Read at emission time: a first-turn system observation can land inside
                      // the very turn that reports the delivery.
                      ...(launch?.systemKey !== undefined ? { systemKey: launch.systemKey } : {}),
                      ...(launch !== undefined ? { harness: launch.harness } : {}),
                    }),
                  catch: (cause) => new PassiveCaptureError({ cause }),
                })
              );
            };
      yield* Effect.sync(() => {
        setNativeTurnPhase(slot, 'injecting');
        slot.hasServedTurn = true;
        manager.registry.clearTypedCompletion(pid);
      });
      const resumed = yield* Effect.tryPromise({
        try: () => resumeTurn.call(service, pid, args.prompt, adapterCallback),
        catch: (cause) => new TurnResumeError({ cause, message: errorMessage(cause) }),
      }).pipe(Effect.result);
      if (resumed._tag === 'Failure') {
        yield* Effect.sync(() => setNativeTurnPhase(slot, defaultNativeTurnPhase()));
        return yield* Effect.fail(resumed.failure);
      }
      // The turn can settle before `resumeTurn` resolves (a synchronous harness
      // can answer the prompt and emit turn-end/settlement in one read). Only
      // mark the turn in flight while this dispatch is still the active phase,
      // so a completed turn's idle reset is never overwritten.
      yield* Effect.sync(() => {
        if (slot.nativeTurnPhase === 'injecting') {
          setNativeTurnPhase(slot, 'turn_in_flight');
        }
      });
    });
  }

  // ── Start admission ──────────────────────────────────────────────────────

  private killExistingBeforeSpawnEffect(
    chatroomId: string,
    role: string,
    workingDir?: string
  ): Effect.Effect<void> {
    const manager = this;
    return Effect.gen(function* () {
      const key = agentKey(chatroomId, role, workingDir);
      yield* Effect.promise(() =>
        manager.killInMemorySlotIfAlive(key, chatroomId, role, workingDir)
      );
      yield* manager.killPersistedProcessIfAliveEffect(chatroomId, role, workingDir);
    });
  }

  private async killInMemorySlotIfAlive(
    key: string,
    chatroomId: string,
    role: string,
    workingDir?: string
  ): Promise<void> {
    const slot = this.registry.slots.get(key);
    if (
      slot?.pid &&
      isProcessAlive(this.deps.processes.kill, slot.pid) &&
      (slot.state === AGENT_SLOT_STATE.RUNNING || slot.state === AGENT_SLOT_STATE.SPAWNING)
    ) {
      const pid = slot.pid;
      slot.state = AGENT_SLOT_STATE.STOPPING;
      const stopGeneration = this.registry.bumpStopGeneration(slot);
      slot.stoppingSince = this.deps.clock.now();
      await this.stop.doStop(
        key,
        slot,
        pid,
        { chatroomId, role, reason: DaemonStartReasonCode.RESPAWN, workingDir },
        stopGeneration
      );
    }
  }

  private killPersistedProcessIfAliveEffect(
    chatroomId: string,
    role: string,
    workingDir?: string
  ): Effect.Effect<void> {
    const manager = this;
    return Effect.gen(function* () {
      const listed = yield* Effect.tryPromise({
        try: () => manager.deps.persistence.listAgentEntries(manager.deps.machineId),
        catch: (cause) => new PersistedAgentEntriesError({ cause }),
      }).pipe(Effect.result);
      if (listed._tag === 'Failure') {
        return;
      }

      const persisted = listed.success.find(
        (e) =>
          e.chatroomId === chatroomId &&
          e.role.toLowerCase() === role.toLowerCase() &&
          (!workingDir || !e.entry.workingDir || e.entry.workingDir === workingDir)
      );
      if (!persisted) {
        return;
      }

      const { pid, harness } = persisted.entry;
      if (!isProcessAlive(manager.deps.processes.kill, pid)) {
        yield* Effect.tryPromise({
          try: () =>
            manager.deps.persistence.clearAgentPid(
              manager.deps.machineId,
              chatroomId,
              role,
              workingDir
            ),
          catch: (cause) => new AgentPidClearError({ cause }),
        }).pipe(Effect.result);
        return;
      }

      const key = agentKey(chatroomId, role, workingDir);
      const currentSlot = manager.registry.slots.get(key);
      if (currentSlot?.pid === pid && currentSlot.state !== AGENT_SLOT_STATE.IDLE) {
        return;
      }

      yield* Effect.promise(() => manager.stop.stopPersistedProcess(pid, harness));

      const exitArgs = {
        sessionId: manager.deps.sessionId,
        machineId: manager.deps.machineId,
        chatroomId,
        role,
        pid,
        stopReason: 'daemon.respawn' as const,
        exitCode: undefined as number | undefined,
        signal: undefined as string | undefined,
        agentHarness: harness,
      };
      yield* Effect.sync(() => {
        manager.exit.recordAgentExit(role, exitArgs, 'Failed to record agent exit before respawn');
      });

      yield* Effect.promise(() => manager.exit.clearAgentPidQuietly(chatroomId, role, workingDir));
    });
  }

  /**
   * Record a refused admission as an audit event.
   *
   * Constraint: audit only. A refusal must not enqueue a lifecycle status fact,
   * because a live agent keeps its current status when a replacement is refused.
   */
  private emitStartRefusedEffect(opts: EnsureRunningOpts, error: string): Effect.Effect<void> {
    const manager = this;
    return Effect.gen(function* () {
      yield* Effect.sync(() =>
        console.log(
          `[AgentProcessManager] start refused: chatroom=${opts.chatroomId} role=${opts.role} reason=${opts.reason} error=${error}`
        )
      );
      const logged = yield* Effect.tryPromise({
        try: () =>
          logDaemonAuditEvent(manager.deps.logEvent, {
            type: 'agent.startFailed',
            chatroomId: opts.chatroomId,
            role: opts.role,
            machineId: manager.deps.machineId,
            agentHarness: opts.agentHarness,
            workingDir: opts.workingDir,
            reason: opts.reason,
            error,
            ...(opts.taskId === undefined ? {} : { taskId: opts.taskId }),
          }),
        catch: (cause) => new StartRefusedAuditError({ cause }),
      }).pipe(Effect.result);
      if (logged._tag === 'Failure') {
        yield* Effect.sync(() =>
          console.log(
            `   ⚠️  Failed to record refused start for ${opts.role}: ${errorMessage(logged.failure.cause)}`
          )
        );
      }
    });
  }

  private executeEnsureRunningEffect(
    key: string,
    slot: AgentSlot,
    opts: EnsureRunningOpts
  ): Effect.Effect<OperationResult> {
    const manager = this;
    const priorState = slot.state;
    const clearStartOperation = Effect.sync(() => {
      if (slot.pendingOperation) {
        slot.pendingOperation = undefined;
      }
      slot.startOperation = undefined;
      slot.startIntent = undefined;
    });
    return Effect.gen(function* () {
      yield* Effect.sync(() => {
        slot.state = AGENT_SLOT_STATE.SPAWNING;
        manager.registry.notifyAgentPresenceChanged();
      });
      const admission = yield* manager.authorizeStartEffect(opts, 'consume').pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            const error = Cause.squash(cause);
            yield* Effect.sync(() => {
              slot.state = priorState;
            });
            yield* Effect.try({
              try: () => manager.registry.notifyAgentPresenceChanged(),
              catch: (notifyError) => new PresenceNotifyError({ cause: notifyError }),
            }).pipe(
              Effect.catchTag('PresenceNotifyError', (notifyError) =>
                Effect.sync(() =>
                  console.warn(
                    '[AgentProcessManager] Failed to notify after start authorization error',
                    notifyError.cause
                  )
                )
              )
            );
            const failure = `authorization_failed: ${errorMessage(error)}`;
            yield* manager.emitStartRefusedEffect(opts, failure);
            return { ok: false, result: { success: false, error: failure } } as const;
          })
        )
      );
      if (!admission.ok) {
        // Refusal must not disturb a live process: restore what was there before admission.
        yield* Effect.sync(() => {
          slot.state = priorState;
          manager.registry.notifyAgentPresenceChanged();
        });
        yield* manager.emitStartRefusedEffect(opts, admission.result.error ?? 'start_rejected');
        return admission.result;
      }
      yield* manager.killExistingBeforeSpawnEffect(opts.chatroomId, opts.role, opts.workingDir);
      yield* Effect.sync(() => {
        slot.state = AGENT_SLOT_STATE.SPAWNING;
        manager.registry.notifyAgentPresenceChanged();
      });
      return yield* manager.launchAuthorizedStartEffect(key, slot, admission.start);
    }).pipe(Effect.ensuring(clearStartOperation));
  }

  // ── Gates ────────────────────────────────────────────────────────────────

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

  private validateWorkingDirGateEffect(
    start: AuthorizedAgentStart,
    slot: AgentSlot
  ): Effect.Effect<OperationResult | null> {
    const manager = this;
    const { workingDir } = start.configuration;
    return Effect.gen(function* () {
      const statResult = yield* Effect.tryPromise({
        try: async () => (await manager.deps.fs.stat(workingDir)).isDirectory(),
        catch: (cause) => new WorkingDirStatError({ cause }),
      }).pipe(Effect.result);
      if (statResult._tag === 'Failure') {
        yield* Effect.sync(() => manager.registry.resetSlotIdle(slot));
        return {
          success: false,
          error: `Working directory does not exist: ${workingDir}`,
        } as const;
      }
      if (!statResult.success) {
        yield* Effect.sync(() => manager.registry.resetSlotIdle(slot));
        return {
          success: false,
          error: `Working directory is not a directory: ${workingDir}`,
        } as const;
      }
      return null;
    });
  }

  private fetchInitPromptResultEffect(
    context: { chatroomId: string; role: string },
    slot: AgentSlot
  ): Effect.Effect<InitPromptOutcome> {
    const manager = this;
    return Effect.gen(function* () {
      const fetched = yield* Effect.tryPromise({
        try: () =>
          manager.deps.backend.query(api.messages.getInitPrompt, {
            sessionId: manager.deps.sessionId,
            chatroomId: context.chatroomId,
            role: context.role,
            convexUrl: manager.deps.convexUrl,
          }),
        catch: (cause) => new InitPromptFetchError({ cause }),
      }).pipe(Effect.result);
      if (fetched._tag === 'Failure') {
        yield* Effect.sync(() => manager.registry.resetSlotIdle(slot));
        return {
          ok: false,
          result: {
            success: false,
            error: `Failed to fetch init prompt: ${errorMessage(fetched.failure.cause)}`,
          },
        } as const;
      }

      const initPromptResult = fetched.success;
      if (!initPromptResult?.prompt) {
        yield* Effect.sync(() => manager.registry.resetSlotIdle(slot));
        return {
          ok: false,
          result: { success: false, error: 'Failed to fetch init prompt from backend' },
        } as const;
      }

      return {
        ok: true,
        initialMessage: initPromptResult.initialMessage,
        rolePrompt: initPromptResult.rolePrompt,
        // Additive backend hint: a pre-feature deployment omits it and must receive no
        // capture traffic at all (prd R7).
        promptSnapshotsEnabled: initPromptResult.promptSnapshotsEnabled === true,
      } as const;
    });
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
        // Passive capture (prd R7): a capture fault never changes spawn behaviour.
        Effect.runSyncExit(
          Effect.try({
            try: () => {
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
            },
            catch: (cause) => new PassiveCaptureError({ cause }),
          })
        );
      },
    };
  }

  // ── Spawn ────────────────────────────────────────────────────────────────

  private spawnAgentForEnsureRunningEffect(
    slot: AgentSlot,
    start: AuthorizedAgentStart,
    initPrompt: InitPromptData
  ): Effect.Effect<SpawnOutcome> {
    const manager = this;
    const { configuration } = start;
    return Effect.gen(function* () {
      const service = manager.deps.agentServices.get(configuration.agentHarness);
      if (!service) {
        yield* Effect.sync(() => manager.registry.resetSlotIdle(slot));
        return {
          ok: false,
          result: { success: false, error: `Unknown agent harness: ${configuration.agentHarness}` },
        } as const;
      }

      const initialMessage = start.initPrompt ?? initPrompt.initialMessage;
      const systemPrompt = start.systemPrompt ?? initPrompt.rolePrompt;
      const { deferInitialTurn, prompt } = resolveNativeSpawnPolicy(
        configuration.agentHarness,
        initialMessage
      );
      // Always bind a fresh launch context; only publish the sink when capture is advertised.
      const capture = manager.beginLaunchCapture(start, slot);
      const spawned = yield* Effect.tryPromise({
        try: () =>
          service.spawn({
            workingDir: configuration.workingDir,
            prompt,
            systemPrompt,
            model: configuration.model,
            context: {
              machineId: manager.deps.machineId,
              chatroomId: start.chatroomId,
              role: start.role,
            },
            resolvedConvexUrl: manager.deps.convexUrl,
            deferInitialTurn,
            wantResume: start.wantResume,
            ...(initPrompt.promptSnapshotsEnabled
              ? { onSystemPromptObserved: capture.onSystemPromptObserved }
              : {}),
          }),
        catch: (cause) => new AgentSpawnError({ cause }),
      }).pipe(Effect.result);
      if (spawned._tag === 'Failure') {
        yield* Effect.sync(() => manager.registry.resetSlotIdle(slot));
        return {
          ok: false,
          result: {
            success: false,
            error: `Failed to spawn agent: ${errorMessage(spawned.failure.cause)}`,
          },
        } as const;
      }
      return { ok: true, spawnResult: spawned.success } as const;
    });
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
    this.registry.notifyAgentPresenceChanged();
  }

  private emitSpawnedAgentUpdateEffect(
    start: AuthorizedAgentStart,
    spawnResult: SpawnResult,
    pid: number
  ): Effect.Effect<void> {
    const manager = this;
    const { configuration } = start;
    return Effect.gen(function* () {
      void Effect.runPromise(
        Effect.tryPromise({
          try: () =>
            logDaemonAuditEvent(manager.deps.logEvent, {
              type: 'agent.started',
              chatroomId: start.chatroomId,
              role: start.role,
              machineId: manager.deps.machineId,
              agentHarness: configuration.agentHarness,
              model: configuration.model,
              workingDir: configuration.workingDir,
              pid,
              reason: start.reason,
              ...(spawnResult.harnessSessionId
                ? { harnessSessionId: spawnResult.harnessSessionId }
                : {}),
            }),
          catch: (cause) => new StartedAuditError({ cause }),
        }).pipe(
          Effect.catchCause((cause) => {
            const error = Cause.squash(cause);
            const detail = error instanceof StartedAuditError ? error.cause : error;
            return Effect.sync(() =>
              console.log(`   ⚠️  Failed to record agent.started event: ${errorMessage(detail)}`)
            );
          })
        )
      );

      const emittedAt = manager.deps.clock.now();
      const enqueued = yield* Effect.tryPromise({
        try: () =>
          manager.deps.lifecycleOutbox.enqueue({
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
          }),
        catch: (cause) => new SpawnedFactEnqueueError({ cause }),
      }).pipe(Effect.result);
      if (enqueued._tag === 'Failure') {
        yield* Effect.sync(() =>
          console.log(
            `   ⚠️  Failed to enqueue agent spawned lifecycle fact: ${errorMessage(enqueued.failure.cause)}`
          )
        );
      }
    });
  }

  private registerSpawnCallbacks(
    slot: AgentSlot,
    start: AuthorizedAgentStart,
    spawnResult: SpawnResult,
    pid: number
  ): void {
    const manager = this;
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
      manager.runAgentEndCallback(
        start,
        'process-exit reconciliation failed',
        Effect.gen(function* () {
          const currentSlot = [...manager.registry.slots.entries()].find(
            ([candidateKey, candidate]) =>
              candidateKey === agentKey(start.chatroomId, start.role, configuration.workingDir) &&
              candidate.pid === pid
          )?.[1];
          const hasUnresolvedNativeTurn =
            currentSlot?.pid === pid &&
            currentSlot.nativeTurnPhase === 'turn_in_flight' &&
            !manager.registry.hasTypedCompletion(pid);

          if (hasUnresolvedNativeTurn) {
            yield* Effect.tryPromise({
              try: () =>
                manager.runSerializedAgentEnd(start, pid, {
                  turnId: `${pid}:process-exit`,
                  status: 'process_exited',
                  source: 'agent-process-manager.process-exit',
                  error: signal
                    ? `process exited with signal ${signal}`
                    : `process exited with code ${code ?? 'unknown'}`,
                }),
              catch: (cause) => new AgentEndCallbackError({ cause }),
            });
          }

          yield* Effect.sync(() => manager.registry.clearTypedCompletion(pid));
          yield* Effect.tryPromise({
            try: () =>
              manager.exit.handleExit({
                chatroomId: start.chatroomId,
                role: start.role,
                workingDir: configuration.workingDir,
                pid,
                code,
                signal,
              }),
            catch: (cause) => new AgentEndCallbackError({ cause }),
          });
        })
      );
    });

    if (spawnResult.onTurnResult) {
      spawnResult.onTurnResult((completion) => {
        manager.registry.markTypedCompletion(pid);
        manager.runAgentEndCallback(
          start,
          'typed turn-result handling failed',
          Effect.tryPromise({
            try: () => manager.runSerializedAgentEnd(start, pid, completion),
            catch: (cause) => new AgentEndCallbackError({ cause }),
          })
        );
      });
    } else if (spawnResult.onAgentEnd) {
      spawnResult.onAgentEnd(() => {
        manager.runAgentEndCallback(
          start,
          'turn-end handling failed',
          Effect.tryPromise({
            try: () => manager.runSerializedAgentEnd(start, pid),
            catch: (cause) => new AgentEndCallbackError({ cause }),
          })
        );
      });
    }

    wireTokenActivityReporting({
      chatroomId: start.chatroomId,
      role: start.role,
      spawnResult,
      now: () => this.deps.clock.now(),
      activityEmitter: spawnResult.activityEmitter,
      onTurnProgress: (event) => this.registry.emitAgentTurnProgress(event),
    });
  }

  /** Run one turn-end resolution inside the per-agent serialized section. */
  private runSerializedAgentEnd(
    start: AuthorizedAgentStart,
    pid: number,
    completion?: TurnCompletionResult
  ): Promise<void> {
    const key = {
      chatroomId: start.chatroomId,
      role: start.role,
      workingDir: start.configuration.workingDir,
    };
    return this.registry.runSerializedForAgent(key, () =>
      this.exit.runHandleAgentEnd({
        ...key,
        pid,
        harness: start.configuration.agentHarness,
        ...(completion === undefined ? {} : { completion }),
      })
    );
  }

  /** Run one spawn callback effect and log its failure without rethrowing. */
  private runAgentEndCallback(
    start: AuthorizedAgentStart,
    failure: string,
    effect: Effect.Effect<void, AgentEndCallbackError>
  ): void {
    const report = this.agentEndFailureHandler(start, failure);
    void Effect.runPromise(
      effect.pipe(
        // Log a tagged failure and an unexpected defect with the callback label.
        Effect.catchCause((cause) => {
          const error = Cause.squash(cause);
          return Effect.sync(() =>
            report(error instanceof AgentEndCallbackError ? error.cause : error)
          );
        })
      )
    );
  }

  private agentEndFailureHandler(
    start: AuthorizedAgentStart,
    failure: string
  ): (error: unknown) => void {
    return (error: unknown) => {
      console.warn(
        `[AgentProcessManager] ${failure} for ${start.role}@${start.chatroomId}: ${error instanceof Error ? error.message : String(error)}`
      );
    };
  }

  private finalizeRunningSlotEffect(
    key: string,
    slot: AgentSlot,
    start: AuthorizedAgentStart,
    spawnResult: SpawnResult,
    wantResume: boolean
  ): Effect.Effect<void> {
    const manager = this;
    const { pid } = spawnResult;
    return Effect.gen(function* () {
      yield* Effect.sync(() =>
        manager.assignRunningSlotState(key, slot, start, spawnResult, wantResume, pid)
      );
      // Enqueue acknowledges the local durable write, never backend delivery.
      yield* manager.emitSpawnedAgentUpdateEffect(start, spawnResult, pid);

      yield* Effect.tryPromise({
        try: () =>
          manager.deps.persistence.persistAgentPid(
            manager.deps.machineId,
            start.chatroomId,
            start.role,
            pid,
            start.configuration.agentHarness,
            start.configuration.workingDir
          ),
        catch: (cause) => new AgentPidPersistError({ cause }),
      }).pipe(Effect.result);

      yield* Effect.sync(() => {
        manager.registerSpawnCallbacks(slot, start, spawnResult, pid);
        setNativeTurnPhase(slot, defaultNativeTurnPhase());
      });
      yield* Effect.promise(() => manager.emitNativeWaiting(start.chatroomId, start.role));
      yield* Effect.sync(() =>
        manager.registry.emitAgentStarted({
          chatroomId: start.chatroomId,
          role: start.role,
          reason: start.reason,
        })
      );
    });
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

  // ── Authorization ────────────────────────────────────────────────────────

  private authorizeStartEffect(
    opts: EnsureRunningOpts,
    mode: 'consume' | 'peek'
  ): Effect.Effect<StartAdmission> {
    const manager = this;
    return Effect.gen(function* () {
      const rateLimit = manager.checkRateLimitGate(opts, mode);
      if (rateLimit) return { ok: false, result: rateLimit } as const;

      const { agentHarness, model, workingDir, ...startOptions } = opts;
      const intent: LaunchIntent = {
        agentHarness,
        workingDir,
        ...(model === undefined ? {} : { model }),
      };
      const args = {
        sessionId: manager.deps.sessionId as SessionId,
        machineId: manager.deps.machineId,
        chatroomId: opts.chatroomId as Id<'chatroom_rooms'>,
        role: opts.role,
        reason: opts.reason,
        configuration: intent,
        ...(opts.taskId === undefined ? {} : { taskId: opts.taskId as Id<'chatroom_tasks'> }),
      } satisfies FunctionArgs<typeof api.machines.authorizeAgentStart>;
      const authorizedResult = yield* Effect.tryPromise({
        try: () => manager.deps.backend.mutation(api.machines.authorizeAgentStart, args),
        catch: (cause) => new StartAuthorizationRequestError({ cause }),
      }).pipe(Effect.result);
      if (authorizedResult._tag === 'Failure') {
        const message = errorMessage(authorizedResult.failure.cause);
        return {
          ok: false,
          result: { success: false, error: `authorization_unavailable: ${message}` },
        } as const;
      }
      const authorization: FunctionReturnType<typeof api.machines.authorizeAgentStart> =
        authorizedResult.success;
      if (!authorization.allowed) {
        return { ok: false, result: { success: false, error: authorization.reason } } as const;
      }
      // Fail closed against an older backend that admits a configured launch
      // without naming the exact snapshot it authorized.
      if (!('binding' in authorization) || authorization.binding === undefined) {
        return {
          ok: false,
          result: { success: false, error: 'launch_binding_unavailable' },
        } as const;
      }
      const configuration: AgentLaunchConfiguration = {
        ...intent,
        binding: authorization.binding,
      };
      const start: AuthorizedAgentStart = { ...startOptions, configuration };
      return { ok: true, start } as const;
    });
  }

  private launchAuthorizedStartEffect(
    key: string,
    slot: AgentSlot,
    start: AuthorizedAgentStart
  ): Effect.Effect<OperationResult> {
    const manager = this;
    const { configuration, wantResume } = start;
    return Effect.gen(function* () {
      yield* Effect.sync(() =>
        console.log(
          `[AgentProcessManager] harness start: role=${start.role} harness=${configuration.agentHarness} wantResume=${wantResume} reason=${start.reason}`
        )
      );
      const workingDirGate = yield* manager.validateWorkingDirGateEffect(start, slot);
      if (workingDirGate) return workingDirGate;

      const initPrompt = yield* manager.fetchInitPromptResultEffect(
        { chatroomId: start.chatroomId, role: start.role },
        slot
      );
      if (!initPrompt.ok) return initPrompt.result;

      // Last async boundary before launch: a room stop fence acquired while this
      // spawn was preparing must not be crossed. The admitted operation is
      // drained by the stop, and the recheck here is the final gate.
      if (isChatroomStopScopeActive(start.chatroomId)) {
        yield* Effect.sync(() => manager.registry.resetSlotIdle(slot));
        return { success: false, error: 'stop_in_progress' } as const;
      }

      const spawn = yield* manager.spawnAgentForEnsureRunningEffect(slot, start, initPrompt);
      if (!spawn.ok) return spawn.result;

      yield* manager.finalizeRunningSlotEffect(key, slot, start, spawn.spawnResult, wantResume);
      return {
        success: true,
        pid: spawn.spawnResult.pid,
        disposition: AGENT_START_DISPOSITION.STARTED,
      } as const;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          const error = Cause.squash(cause);
          yield* Effect.sync(() => manager.registry.resetSlotIdle(slot));
          return {
            success: false,
            error: `Unexpected error: ${errorMessage(error)}`,
          } as const;
        })
      )
    );
  }
}
