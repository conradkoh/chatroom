import { NATIVE_TASK_INJECTED_ACTION } from '@workspace/backend/src/domain/entities/participant.js';
import {
  shouldEmitSessionAugmentation,
  resolveSessionAugmentationForTask,
  sessionAugmentationNewSessionStarted,
  taskRequestsNativeColdSession,
} from '@workspace/backend/src/domain/handoff/parse-session-augmentation.js';
import { Effect } from 'effect';

import { ensureColdSessionBeforeNativeInject } from './native-cold-session-before-inject.js';
import type {
  NativeDeliveryPromptRecordHint,
  NativeDeliveryPromptSource,
  NativeTaskDeliveryAgentPort,
  NativeTaskDeliveryAuditPort,
  NativeTaskDeliveryGateway,
} from './ports/native-task-delivery.js';
import { getErrorMessage } from '../../../../utils/convex-error.js';
import {
  buildActivityLifecycleFact,
  type AgentLifecycleFact,
} from '../../../domain/entities/agent-lifecycle-fact.js';
import type { AssignedTaskWithContent } from '../../../domain/entities/assigned-task.js';
import { buildNativeInjectionPrompt } from '../../../domain/usecase/native-task-injector-logic.js';
import type { AcceptedDeliveryObservation } from '../../../infrastructure/local/harness/services/remote-agent-service.js';
import type { AgentKey, SerializedAgentOperations } from '../../agent-process-contracts.js';
import type {
  AgentConfigEntry,
  AgentConfigRegistry,
} from '../../chatroom-workspace-configuration-service/index.js';

export type NativeInjectorAgentMgr = NativeTaskDeliveryAgentPort;

/** Shared daemon session + backend handles for native delivery. */
export interface NativeDeliverySessionHandles {
  sessionId: string;
  machineId: string;
  logEvent?: ((event: Record<string, unknown>) => Promise<void>) | undefined;
  /** Legacy transport handle retained for composition adapters. */
  backend: {
    mutation: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
    query: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
  };
}

export interface NativeInjectorDeps extends NativeDeliverySessionHandles {
  isCurrent?: (() => boolean) | undefined;
  /** Daemon-local source of agent harness/model/workingDir configuration. */
  configurationService: AgentConfigRegistry;
  /** Runtime configuration selected by the delivery pass that acquired the slot. */
  agentConfigOverride?: AgentConfigEntry | undefined;
  agentMgr: NativeInjectorAgentMgr;
  /** Narrow coordination capability used by the cold-session flow. */
  runSerializedForAgent: <T>(
    key: AgentKey,
    options: { timeoutMs: number },
    operation: (ops: SerializedAgentOperations, context: { signal: AbortSignal }) => Promise<T>
  ) => Promise<T>;
  lifecycleOutbox?: { enqueue: (fact: AgentLifecycleFact) => Promise<unknown> } | undefined;
  convexUrl?: string | undefined;
  /**
   * Claims one task in the daemon's durable task store and queues its
   * projection fact. Throws when the task is no longer in the store.
   */
  claimTask: (args: { chatroomId: string; role: string; taskId: string }) => void;
  taskGateway: NativeTaskDeliveryGateway;
  /** Optional staged prompt source around `taskGateway`; absent uses the gateway directly. */
  deliveryReader?: NativeDeliveryPromptSource | undefined;
  audit: NativeTaskDeliveryAuditPort;
  onTaskDelivered?:
    | ((args: {
        chatroomId: string;
        role: string;
        taskId: string;
        harnessSessionId: string;
      }) => void)
    | undefined;
}

class NativeDeliveryCancelledError extends Error {
  constructor() {
    super('native delivery attempt was cancelled');
    this.name = 'NativeDeliveryCancelledError';
  }
}

function ensureCurrent(deps: NativeInjectorDeps): void {
  if (deps.isCurrent?.() === false) throw new NativeDeliveryCancelledError();
}

async function emitTaskDeliveryFailed(
  deps: NativeInjectorDeps,
  args: {
    chatroomId: string;
    role: string;
    taskId?: string | undefined;
    error: string;
  }
): Promise<void> {
  if (deps.isCurrent?.() === false) return;
  try {
    await deps.audit.emit({
      type: 'agent.taskDeliveryFailed',
      chatroomId: args.chatroomId,
      role: args.role,
      machineId: deps.machineId,
      taskId: args.taskId,
      error: args.error,
    });
  } catch {
    // Non-critical observability
  }
}

function reportDeliveryFailureEffect(
  deps: NativeInjectorDeps,
  args: { chatroomId: string; role: string; taskId: string; error: string }
): Effect.Effect<void, never, never> {
  return Effect.tryPromise({
    try: () => emitTaskDeliveryFailed(deps, args),
    catch: () => undefined,
  }).pipe(Effect.catch(() => Effect.void));
}

function applyColdSessionIfRequested(
  task: AssignedTaskWithContent,
  deps: NativeInjectorDeps,
  chatroomId: string,
  role: string,
  taskId: AssignedTaskWithContent['taskId']
): Effect.Effect<{ harnessSessionId: string } | { failed: true; error: string }, never, never> {
  return Effect.gen(function* () {
    ensureCurrent(deps);
    const coldSessionResult = yield* Effect.tryPromise({
      try: () => ensureColdSessionBeforeNativeInject(task, deps),
      catch: (err) => err,
    }).pipe(Effect.result);
    ensureCurrent(deps);

    if (coldSessionResult._tag === 'Failure' || !coldSessionResult.success) {
      const error =
        coldSessionResult._tag === 'Failure'
          ? getErrorMessage(coldSessionResult.failure)
          : 'cold session restart failed';
      yield* reportDeliveryFailureEffect(deps, {
        chatroomId,
        role,
        taskId: taskId as string,
        error,
      });
      return { failed: true as const, error };
    }

    return { harnessSessionId: coldSessionResult.success };
  });
}

function claimTaskForDelivery(
  task: AssignedTaskWithContent,
  deps: NativeInjectorDeps
): Effect.Effect<void, unknown, never> {
  return Effect.gen(function* () {
    ensureCurrent(deps);
    const { chatroomId, taskId, agentConfig } = task;
    const { role } = agentConfig;
    const claimResult = yield* Effect.try({
      try: () => deps.claimTask({ chatroomId, role, taskId: taskId as string }),
      catch: (err) => err,
    }).pipe(Effect.result);
    ensureCurrent(deps);

    if (claimResult._tag === 'Failure') {
      yield* reportDeliveryFailureEffect(deps, {
        chatroomId,
        role,
        taskId: taskId as string,
        error: getErrorMessage(claimResult.failure),
      });
      return yield* Effect.fail(claimResult.failure);
    }
  });
}

type HarnessSessionResolution =
  | { readonly kind: 'use-existing'; readonly harnessSessionId: string }
  | { readonly kind: 'cold-start' }
  | { readonly kind: 'missing' };

/**
 * Decide how to obtain a harness session without performing any effect.
 * Continue policy requires an existing real session; an absent session must
 * fail before receipt/injection rather than leak a placeholder.
 */
function resolveHarnessSessionPolicy(
  task: AssignedTaskWithContent,
  initialHarnessSessionId: string | undefined
): HarnessSessionResolution {
  if (
    !taskRequestsNativeColdSession({
      content: task.taskContent ?? '',
      taskEnvelope: task.taskEnvelope,
      startInNewSession: task.startInNewSession,
    })
  ) {
    if (!initialHarnessSessionId) return { kind: 'missing' };
    return { kind: 'use-existing', harnessSessionId: initialHarnessSessionId };
  }
  return { kind: 'cold-start' };
}

function resolveHarnessSessionForInject(
  task: AssignedTaskWithContent,
  deps: NativeInjectorDeps,
  initialHarnessSessionId: string | undefined
): Effect.Effect<
  { harnessSessionId: string; sessionAugmentationEmitted: boolean },
  unknown,
  never
> {
  return Effect.gen(function* () {
    ensureCurrent(deps);
    const { chatroomId, taskId, agentConfig } = task;
    const { role } = agentConfig;

    const policy = resolveHarnessSessionPolicy(task, initialHarnessSessionId);
    if (policy.kind === 'missing') {
      return yield* Effect.fail(new Error('harness session missing for continue inject'));
    }
    if (policy.kind === 'use-existing') {
      return { harnessSessionId: policy.harnessSessionId, sessionAugmentationEmitted: false };
    }

    const coldSession = yield* applyColdSessionIfRequested(task, deps, chatroomId, role, taskId);
    if ('failed' in coldSession) {
      return yield* Effect.fail(new Error(coldSession.error));
    }

    return {
      harnessSessionId: coldSession.harnessSessionId,
      sessionAugmentationEmitted: true,
    };
  });
}

function emitSessionAugmentationIfNeeded(
  task: AssignedTaskWithContent,
  deps: NativeInjectorDeps,
  harnessSessionId: string,
  sessionAugmentationEmitted: boolean,
  augmentationMode: ReturnType<typeof resolveSessionAugmentationForTask>
): Effect.Effect<void, never, never> {
  const isCurrent = deps.isCurrent ?? (() => true);
  const { chatroomId, taskId, agentConfig } = task;
  const { role } = agentConfig;
  if (!shouldEmitSessionAugmentation(role, augmentationMode) || sessionAugmentationEmitted) {
    return Effect.void;
  }

  return Effect.tryPromise({
    try: async () => {
      if (!isCurrent()) return;
      await deps.audit.emit({
        type: 'agent.sessionAugmented',
        chatroomId,
        role,
        machineId: deps.machineId,
        taskId,
        mode: augmentationMode,
        newSessionStarted: sessionAugmentationNewSessionStarted(augmentationMode),
        harnessSessionId,
      });
      if (!isCurrent()) return;
      await deps.taskGateway.recordSessionAugmentation({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        chatroomId,
        role,
        taskId,
        mode: augmentationMode,
        newSessionStarted: sessionAugmentationNewSessionStarted(augmentationMode),
        harnessSessionId,
      });
    },
    catch: (err) => err,
  }).pipe(Effect.catch(() => Effect.void));
}

/**
 * Include `key: value` only when defined, so an absent observation field is omitted from the
 * payload rather than sent as `undefined`.
 */
function optionalField<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

/**
 * One issued turn's observation callback, bound to this task, role and source message. The
 * manager enriches it with the launching session's frozen system key and harness; the shared
 * writer allocates exactly one attempt UUID per accepted turn. Synchronous and never throws
 * (prd R7). Deliberately *not* gated on `isCurrent`: a stop or handoff immediately after the
 * turn was issued must not discard a genuinely accepted delivery.
 */
function buildAcceptedDeliveryObserver(
  task: AssignedTaskWithContent,
  deps: NativeInjectorDeps,
  hint: NativeDeliveryPromptRecordHint
): (observation: AcceptedDeliveryObservation) => void {
  const { chatroomId, taskId, agentConfig } = task;
  const { role } = agentConfig;
  return (observation) => {
    try {
      deps.taskGateway.writeDeliveredPromptObservation({
        sessionId: deps.sessionId,
        chatroomId,
        messageId: hint.messageId,
        taskId,
        role,
        deliveryKind: 'native_inject',
        observedAt: observation.observedAt,
        ...optionalField('harness', observation.harness),
        ...optionalField('systemKey', observation.systemKey),
        text: observation.text,
      });
    } catch {
      // Passive capture (prd R7).
    }
  };
}

function resumeHarnessWithPrompt(
  task: AssignedTaskWithContent,
  deps: NativeInjectorDeps,
  prompt: string,
  harnessSessionId: string,
  promptRecord?: NativeDeliveryPromptRecordHint | undefined
): Effect.Effect<void, unknown, never> {
  return Effect.gen(function* () {
    ensureCurrent(deps);
    const { chatroomId, taskId, agentConfig } = task;
    const { role } = agentConfig;
    const onAcceptedDelivery =
      promptRecord === undefined
        ? undefined
        : buildAcceptedDeliveryObserver(task, deps, promptRecord);

    const resumeResult = yield* Effect.tryPromise({
      try: () =>
        deps.agentMgr.resumeTurnForSlot({
          chatroomId,
          role,
          prompt,
          ...(onAcceptedDelivery !== undefined ? { onAcceptedDelivery } : {}),
        }),
      catch: (err) => err,
    }).pipe(Effect.result);
    ensureCurrent(deps);

    if (resumeResult._tag === 'Failure') {
      const error = getErrorMessage(resumeResult.failure);
      console.warn(`[NativeTaskInjector] resumeTurn failed for ${role}@${chatroomId}: ${error}`);
      yield* reportDeliveryFailureEffect(deps, {
        chatroomId,
        role,
        taskId: taskId as string,
        error,
      });
      return yield* Effect.fail(resumeResult.failure);
    }

    yield* Effect.tryPromise({
      try: () =>
        deps.audit.emit({
          type: 'agent.taskDelivered',
          chatroomId,
          role,
          machineId: deps.machineId,
          taskId,
        }),
      catch: (err) => err,
    }).pipe(Effect.catch(() => Effect.void));

    ensureCurrent(deps);
    deps.onTaskDelivered?.({
      chatroomId,
      role,
      taskId: taskId as string,
      harnessSessionId,
    });
  });
}

function loadNativeInjectionPrompt(
  task: AssignedTaskWithContent,
  deps: NativeInjectorDeps
): Effect.Effect<
  {
    prompt: string;
    augmentationMode: ReturnType<typeof resolveSessionAugmentationForTask>;
    promptRecord?: NativeDeliveryPromptRecordHint | undefined;
  },
  unknown,
  never
> {
  return Effect.gen(function* () {
    ensureCurrent(deps);
    const { chatroomId, taskId, taskContent, agentConfig } = task;
    const { role } = agentConfig;

    const promptSource = deps.deliveryReader ?? deps.taskGateway;
    const deliveryResult = yield* Effect.tryPromise({
      try: () =>
        promptSource.loadDeliveryPrompt({
          sessionId: deps.sessionId,
          chatroomId,
          role,
          taskId,
          ...(deps.convexUrl ? { convexUrl: deps.convexUrl } : {}),
        }),
      catch: (err) => err,
    }).pipe(Effect.result);
    ensureCurrent(deps);

    if (deliveryResult._tag === 'Failure') {
      yield* reportDeliveryFailureEffect(deps, {
        chatroomId,
        role,
        taskId: taskId as string,
        error: getErrorMessage(deliveryResult.failure),
      });
      return yield* Effect.fail(deliveryResult.failure);
    }

    const augmentationMode = resolveSessionAugmentationForTask(
      {
        content: taskContent,
        taskEnvelope: task.taskEnvelope,
        startInNewSession: task.startInNewSession,
      },
      role
    );

    return {
      augmentationMode,
      prompt: buildNativeInjectionPrompt({
        taskDeliveryOutput: deliveryResult.success.fullCliOutput,
        augmentationMode,
      }),
      ...(deliveryResult.success.promptRecord !== undefined
        ? { promptRecord: deliveryResult.success.promptRecord }
        : {}),
    };
  });
}

function injectNativeTaskPrompt(
  task: AssignedTaskWithContent,
  deps: NativeInjectorDeps,
  harnessSessionId: string,
  sessionAugmentationEmitted: boolean
): Effect.Effect<void, unknown, never> {
  return Effect.gen(function* () {
    ensureCurrent(deps);
    const { chatroomId, taskId, agentConfig } = task;
    const { role } = agentConfig;
    const { prompt, augmentationMode, promptRecord } = yield* loadNativeInjectionPrompt(task, deps);

    // Prompt loading is asynchronous; recheck the delivery generation
    // immediately before the durable activity callback so a delivery already
    // superseded by a verified stop cannot mint a post-stop fact.
    ensureCurrent(deps);
    yield* Effect.tryPromise({
      try: () =>
        deps.lifecycleOutbox
          ? deps.lifecycleOutbox.enqueue(
              buildActivityLifecycleFact({
                chatroomId,
                role,
                action: NATIVE_TASK_INJECTED_ACTION,
                taskId,
              })
            )
          : Promise.reject(new Error('lifecycle outbox missing')),
      catch: (err) => err,
    });

    ensureCurrent(deps);
    yield* Effect.tryPromise({
      try: () =>
        deps.taskGateway.recordReceipt({
          sessionId: deps.sessionId,
          chatroomId,
          taskId,
          role,
          harnessSessionId,
        }),
      catch: (err) => err,
    });

    ensureCurrent(deps);
    yield* emitSessionAugmentationIfNeeded(
      task,
      deps,
      harnessSessionId,
      sessionAugmentationEmitted,
      augmentationMode
    );

    ensureCurrent(deps);
    yield* resumeHarnessWithPrompt(task, deps, prompt, harnessSessionId, promptRecord);
  });
}

export function runNativeInjectionEffect(
  task: AssignedTaskWithContent,
  initialHarnessSessionId: string | undefined,
  deps: NativeInjectorDeps
): Effect.Effect<void, unknown, never> {
  // Every terminal delivery outcome (success, failure, defect or interruption)
  // evicts the snapshot so retries read fresh Convex data.
  const evictSnapshot = Effect.sync(() => {
    try {
      deps.deliveryReader?.evictSnapshot?.({
        chatroomId: task.chatroomId,
        role: task.agentConfig.role,
        taskId: task.taskId,
      });
    } catch {
      // Cache cleanup must never change delivery behavior.
    }
  });
  return Effect.gen(function* () {
    const outcome = yield* Effect.result(
      Effect.gen(function* () {
        ensureCurrent(deps);
        // The cold-session stop runs before the local claim (plan V1): stopping
        // the old slot can never undo a claim the daemon already recorded.
        const session = yield* resolveHarnessSessionForInject(task, deps, initialHarnessSessionId);
        ensureCurrent(deps);
        yield* claimTaskForDelivery(task, deps);
        ensureCurrent(deps);
        yield* injectNativeTaskPrompt(
          task,
          deps,
          session.harnessSessionId,
          session.sessionAugmentationEmitted
        );
      }).pipe(Effect.ensuring(evictSnapshot))
    );
    if (outcome._tag === 'Failure') {
      return yield* Effect.fail(outcome.failure);
    }
  });
}
