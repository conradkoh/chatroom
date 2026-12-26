import { randomUUID } from 'node:crypto';

import { Data, Duration, Effect } from 'effect';

import { assertStartSucceeded, assertStopSucceeded } from './operation-result-assertions.js';
import type {
  AgentProcessCommandBus,
  AgentProcessCommandMessage,
} from './ports/agent-process-command-bus.js';
import type {
  EnsureAgentProcessInput,
  HandleAgentProcessExitInput,
  AgentProcessOperationResult,
  AcquireNativeDeliverySlotInput,
  StopAgentProcessInput,
  AgentStartProbe,
} from './ports/agent-process-lifecycle.js';
import type {
  AgentProcessNotification,
  AgentProcessNotificationFilter,
  AgentProcessNotificationListener,
  AgentProcessNotifier,
} from './ports/agent-process-notifier.js';
import type {
  AgentProcessSlotView,
  AgentSessionLostHandler,
  AgentStartedHandler,
  AgentTurnEndedHandler,
  AgentTurnProgressHandler,
} from '../../../domain/entities/agent-process.js';
import { isSlotRunning, isTurnPhaseIdle } from '../../../domain/usecase/check-agent-slot.js';
import type { AcceptedDeliveryObservation } from '../../../infrastructure/local/harness/services/remote-agent-service.js';

export interface RestartAgentInput {
  readonly chatroomId: string;
  readonly role: string;
}

export type AgentProcessManagerResetInput =
  | { readonly scope: 'chatroom'; readonly chatroomId: string }
  | { readonly scope: 'chatroom-role'; readonly chatroomId: string; readonly role: string };

export interface AgentKey {
  readonly chatroomId: string;
  readonly role: string;
  readonly workingDir?: string | undefined;
}

export interface SerializedAgentOperations {
  probeStart(input: EnsureAgentProcessInput, signal: AbortSignal): Promise<AgentStartProbe>;
  startAgent(
    input: EnsureAgentProcessInput,
    signal: AbortSignal
  ): Promise<AgentProcessOperationResult>;
  stopAgent(input: StopAgentProcessInput, signal: AbortSignal): Promise<{ success: boolean }>;
}

export interface SerializedAgentOperationOptions {
  readonly timeoutMs: number;
}

export interface SerializedAgentOperationContext {
  readonly signal: AbortSignal;
}

export type AgentProcessManagerCommand =
  | {
      readonly operationId: string;
      readonly type: 'start';
      readonly input: EnsureAgentProcessInput;
    }
  | { readonly operationId: string; readonly type: 'stop'; readonly input: StopAgentProcessInput }
  | { readonly operationId: string; readonly type: 'restart'; readonly input: RestartAgentInput };

export type AgentOperationResult = AgentProcessNotification<
  AgentProcessManagerCommand,
  AgentProcessOperationResult
>;

export interface AgentProcessManagerExecutionPort {
  runSerializedForAgent<T>(key: AgentKey, operation: () => Promise<T>): Promise<T>;
  ensureRunning(opts: EnsureAgentProcessInput): Promise<AgentProcessOperationResult>;
  probeStart(opts: EnsureAgentProcessInput): Promise<AgentStartProbe>;
  stop(opts: StopAgentProcessInput): Promise<{ success: boolean }>;
  handleExit(opts: HandleAgentProcessExitInput): Promise<void>;
  reset(input: AgentProcessManagerResetInput): Promise<void>;

  getSlot(chatroomId: string, role: string, workingDir?: string): AgentProcessSlotView | undefined;
  isStopRequested(
    chatroomId: string,
    role: string,
    generation?: number,
    workingDir?: string
  ): boolean;
  listActive(): { chatroomId: string; role: string; slot: AgentProcessSlotView }[];
  clearStuckStoppingSlot(
    chatroomId: string,
    role: string,
    options?: { clearStopIntent?: boolean; workingDir?: string | undefined }
  ): Promise<boolean>;
  whenTurnEndsIdle(): Promise<void>;
  resumeTurnForSlot(args: {
    chatroomId: string;
    role: string;
    prompt: string;
    workingDir?: string | undefined;
    onAcceptedDelivery?: ((observation: AcceptedDeliveryObservation) => void) | undefined;
  }): Promise<void>;
  subscribeAgentTurnEnded(handler: AgentTurnEndedHandler): () => void;
  subscribeAgentStarted(handler: AgentStartedHandler): () => void;
  subscribeAgentSessionLost(handler: AgentSessionLostHandler): () => void;
  subscribeAgentTurnProgress(handler: AgentTurnProgressHandler): () => void;
}

export interface AgentProcessManagerService {
  /** Enqueue a start operation for one chatroom/role agent. */
  startAgent(input: EnsureAgentProcessInput): Promise<AgentOperationResult>;
  /** Enqueue a stop operation for one chatroom/role agent. */
  stopAgent(input: StopAgentProcessInput): Promise<AgentOperationResult>;
  /** Enqueue a restart operation for one chatroom/role agent. */
  restartAgent(input: RestartAgentInput): Promise<AgentOperationResult>;
  /**
   * Stop command processing, cancel queued callers, and restore the manager to
   * a known empty state. Processing resumes if it was active before reset.
   */
  reset(input: AgentProcessManagerResetInput): Promise<AgentProcessManagerResetResult>;
  /**
   * Run a compound operation exclusively for one agent key. The supplied
   * lifecycle operations execute inside the same serialized section; callers
   * must use them instead of calling the service lifecycle methods recursively.
   */
  runSerializedForAgent<T>(
    key: AgentKey,
    options: SerializedAgentOperationOptions,
    operation: (
      ops: SerializedAgentOperations,
      context: SerializedAgentOperationContext
    ) => Promise<T>
  ): Promise<T>;
  /** Subscribe to execution outcomes from lifecycle commands. */
  subscribe(
    filter: AgentProcessNotificationFilter,
    listener: AgentProcessNotificationListener<AgentProcessManagerCommand>
  ): () => void;

  /** Start and stop the internal queue polling loop. */
  startProcessing(): void;
  stopProcessing(): Promise<void>;

  /** Read-only diagnostic view of service and in-memory queue state. */
  debugState?(): {
    processingStarted: boolean;
    resetting: boolean;
    pendingOperationIds: string[];
    queuedCommands: unknown[];
  };

  /** Non-lifecycle manager operations exposed through the same boundary. */
  handleExit(opts: HandleAgentProcessExitInput): Promise<void>;
  getSlot(chatroomId: string, role: string, workingDir?: string): AgentProcessSlotView | undefined;
  acquireNativeDeliverySlot(
    input: AcquireNativeDeliverySlotInput
  ): Promise<AgentProcessSlotView | null>;
  listActive(): { chatroomId: string; role: string; slot: AgentProcessSlotView }[];
  clearStuckStoppingSlot(
    chatroomId: string,
    role: string,
    options?: { clearStopIntent?: boolean; workingDir?: string | undefined }
  ): Promise<boolean>;
  whenTurnEndsIdle(): Promise<void>;
  resumeTurnForSlot(args: {
    chatroomId: string;
    role: string;
    prompt: string;
    workingDir?: string | undefined;
    onAcceptedDelivery?: ((observation: AcceptedDeliveryObservation) => void) | undefined;
  }): Promise<void>;
  subscribeAgentTurnEnded(handler: AgentTurnEndedHandler): () => void;
  subscribeAgentStarted(handler: AgentStartedHandler): () => void;
  subscribeAgentSessionLost(handler: AgentSessionLostHandler): () => void;
  subscribeAgentTurnProgress(handler: AgentTurnProgressHandler): () => void;
}

export interface AgentProcessManagerResetResult {
  readonly input: AgentProcessManagerResetInput;
  readonly cancelledOperationIds: readonly string[];
  readonly purgedMessageCount: number;
}

export interface AgentProcessManagerServiceDependencies {
  execution: AgentProcessManagerExecutionPort;
  commandBus: AgentProcessCommandBus;
  notifier: AgentProcessNotifier<AgentProcessManagerCommand, AgentProcessOperationResult>;
}

const SLOT_CHANGE_POLL_MS = 100;

/** The serialized operation timeout argument is zero, negative, or not finite. */
class InvalidSerializedTimeoutError extends Data.TaggedError('InvalidSerializedTimeoutError')<{
  readonly message: string;
}> {}

/** The serialized operation exceeded its timeout. */
class SerializedOperationTimeoutError extends Data.TaggedError('SerializedOperationTimeoutError')<{
  readonly message: string;
}> {}

/** An underlying serialized operation or port call rejected. */
class SerializedOperationFailureError extends Data.TaggedError('SerializedOperationFailureError')<{
  readonly cause: unknown;
  readonly message: string;
}> {}

/** An operation callback was invoked after its abort signal fired. */
class AgentOperationCancelledError extends Data.TaggedError('AgentOperationCancelledError')<{
  readonly message: string;
}> {}

/** Native delivery slot acquisition was cancelled before it could finish. */
class NativeDeliverySlotAcquisitionCancelledError extends Data.TaggedError(
  'NativeDeliverySlotAcquisitionCancelledError'
)<{ readonly message: string }> {}

/** A lifecycle command arrived while the manager is resetting. */
class AgentProcessManagerResettingError extends Data.TaggedError(
  'AgentProcessManagerResettingError'
)<{ readonly message: string }> {}

/** Submitting a lifecycle command to the command bus rejected. */
class CommandBusSendError extends Data.TaggedError('CommandBusSendError')<{
  readonly cause: unknown;
}> {}

/** A lifecycle command completed without a success result or error value. */
class AgentLifecycleCommandFailedError extends Data.TaggedError(
  'AgentLifecycleCommandFailedError'
)<{ readonly message: string }> {}

/** A reset purged a queued command and cancelled its caller. */
class AgentProcessResetCancelledError extends Data.TaggedError('AgentProcessResetCancelledError')<{
  readonly message: string;
}> {}

/** A reset operation rejected. */
class AgentProcessResetError extends Data.TaggedError('AgentProcessResetError')<{
  readonly cause: unknown;
  readonly message: string;
}> {}

/** A port operation failed while executing a serialized agent operation. */
class AgentOperationPortError extends Data.TaggedError('AgentOperationPortError')<{
  readonly operation: 'probeStart' | 'startAgent' | 'stopAgent';
  readonly cause: unknown;
  readonly message: string;
}> {}

/** The start or stop result assertion rejected a failed operation result. */
class AgentOperationResultError extends Data.TaggedError('AgentOperationResultError')<{
  readonly operation: 'startAgent' | 'stopAgent';
  readonly cause: unknown;
  readonly message: string;
}> {}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function abortMessage(reason: unknown, fallback: string): string {
  if (reason === undefined) return fallback;
  return reason instanceof Error ? reason.message : String(reason);
}

type DeliverySlotCandidate = AgentProcessSlotView;

// fallow-ignore-next-line complexity
function isNativeDeliveryReady(slot: DeliverySlotCandidate): boolean {
  return (
    isSlotRunning(slot.state) &&
    slot.pid !== undefined &&
    typeof slot.harnessSessionId === 'string' &&
    slot.harnessSessionId.length > 0 &&
    isTurnPhaseIdle(slot.nativeTurnPhase ?? 'idle')
  );
}

function assertNotAbortedEffect(
  signal: AbortSignal | undefined
): Effect.Effect<void, NativeDeliverySlotAcquisitionCancelledError> {
  if (!signal?.aborted) return Effect.void;
  return Effect.fail(
    new NativeDeliverySlotAcquisitionCancelledError({
      message: abortMessage(signal.reason, 'Native delivery slot acquisition cancelled'),
    })
  );
}

type SlotChangeOutcome =
  { readonly kind: 'settled' } | { readonly kind: 'aborted'; readonly reason: unknown };

function waitForSlotChange(
  execution: AgentProcessManagerExecutionPort,
  input: AcquireNativeDeliverySlotInput,
  remainingMs: number
): Promise<SlotChangeOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: SlotChangeOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribeStarted();
      unsubscribeTurnEnded();
      unsubscribeSessionLost();
      input.signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const matches = (event: { chatroomId: string; role: string }) =>
      event.chatroomId === input.chatroomId &&
      event.role.toLowerCase() === input.role.toLowerCase();
    const onStarted = async (event: { chatroomId: string; role: string }) => {
      if (matches(event)) finish({ kind: 'settled' });
    };
    const onTurnEnded = async (event: { chatroomId: string; role: string }) => {
      if (matches(event)) finish({ kind: 'settled' });
    };
    const onSessionLost = (event: { chatroomId: string; role: string }) => {
      if (matches(event)) finish({ kind: 'settled' });
    };
    const onAbort = () => finish({ kind: 'aborted', reason: input.signal?.reason });
    const unsubscribeStarted = execution.subscribeAgentStarted(onStarted);
    const unsubscribeTurnEnded = execution.subscribeAgentTurnEnded(onTurnEnded);
    const unsubscribeSessionLost = execution.subscribeAgentSessionLost(onSessionLost);
    const timer = setTimeout(
      () => finish({ kind: 'settled' }),
      Math.min(remainingMs, SLOT_CHANGE_POLL_MS)
    );
    input.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function messageGroupId(input: { chatroomId: string; role: string; workingDir?: string }): string {
  const base = `${input.chatroomId}:${input.role.toLowerCase()}`;
  return input.workingDir ? `${base}:${input.workingDir}` : base;
}

function commandMessage(command: AgentProcessManagerCommand): {
  body: AgentProcessManagerCommand;
  messageGroupId: string;
} {
  const input = command.input as { chatroomId: string; role: string };
  return { body: command, messageGroupId: messageGroupId(input) };
}

interface PendingOperation {
  resolve(result: AgentOperationResult): void;
  reject(error: unknown): void;
}

function operationIdOf(message: AgentProcessCommandMessage): string {
  const operationId = (message.body as { operationId?: unknown }).operationId;
  return typeof operationId === 'string' ? operationId : message.messageId;
}

/**
 * Composes the imperative service API with the FIFO command queue.
 *
 * Lifecycle methods submit commands and resolve after the consumer completes
 * the command. Callers can use `void service.stopAgent(...)` when completion
 * is intentionally fire-and-forget.
 */
export function createAgentProcessManagerService(
  deps: AgentProcessManagerServiceDependencies
): AgentProcessManagerService {
  const pendingOperations = new Map<string, PendingOperation>();
  let processingStarted = false;
  let resetting = false;
  let resetChain: Promise<unknown> = Promise.resolve();
  let pendingResets = 0;

  const runExclusive = <T>(key: AgentKey, operation: () => Promise<T>): Promise<T> => {
    return deps.execution.runSerializedForAgent(key, operation);
  };

  const runSerializedForAgent = <T>(
    key: AgentKey,
    options: SerializedAgentOperationOptions,
    operation: (
      ops: SerializedAgentOperations,
      context: SerializedAgentOperationContext
    ) => Promise<T>
  ): Promise<T> => {
    if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
      return Effect.runPromise(
        Effect.fail(
          new InvalidSerializedTimeoutError({
            message: 'Serialized agent operation timeout must be positive',
          })
        )
      );
    }

    const controller = new AbortController();
    const timeoutError = new SerializedOperationTimeoutError({
      message: 'Serialized agent operation timed out',
    });
    const assertOperationActive = (
      signal: AbortSignal
    ): Effect.Effect<void, AgentOperationCancelledError> =>
      signal.aborted
        ? Effect.fail(
            new AgentOperationCancelledError({
              message: abortMessage(signal.reason, 'Agent operation cancelled'),
            })
          )
        : Effect.void;
    const operations: SerializedAgentOperations = {
      probeStart: (input, signal) =>
        Effect.runPromise(
          Effect.gen(function* () {
            yield* assertOperationActive(signal);
            return yield* Effect.tryPromise({
              try: () => deps.execution.probeStart(input),
              catch: (cause) =>
                new AgentOperationPortError({
                  operation: 'probeStart',
                  cause,
                  message: errorMessage(cause),
                }),
            });
          })
        ),
      startAgent: (input, signal) =>
        Effect.runPromise(
          Effect.gen(function* () {
            yield* assertOperationActive(signal);
            const result = yield* Effect.tryPromise({
              try: () => deps.execution.ensureRunning(input),
              catch: (cause) =>
                new AgentOperationPortError({
                  operation: 'startAgent',
                  cause,
                  message: errorMessage(cause),
                }),
            });
            yield* Effect.try({
              try: () => assertStartSucceeded(result),
              catch: (cause) =>
                new AgentOperationResultError({
                  operation: 'startAgent',
                  cause,
                  message: errorMessage(cause),
                }),
            });
            return result;
          })
        ),
      stopAgent: (input, signal) =>
        Effect.runPromise(
          Effect.gen(function* () {
            yield* assertOperationActive(signal);
            const result = yield* Effect.tryPromise({
              try: () => deps.execution.stop(input),
              catch: (cause) =>
                new AgentOperationPortError({
                  operation: 'stopAgent',
                  cause,
                  message: errorMessage(cause),
                }),
            });
            yield* Effect.try({
              try: () => assertStopSucceeded(result),
              catch: (cause) =>
                new AgentOperationResultError({
                  operation: 'stopAgent',
                  cause,
                  message: errorMessage(cause),
                }),
            });
            return result;
          })
        ),
    };
    const serialized = Effect.tryPromise({
      try: () =>
        deps.execution.runSerializedForAgent(key, () =>
          Effect.runPromise(
            Effect.gen(function* () {
              if (controller.signal.aborted) return yield* Effect.fail(timeoutError);
              return yield* Effect.tryPromise({
                try: () => operation(operations, { signal: controller.signal }),
                catch: (cause) =>
                  new SerializedOperationFailureError({ cause, message: errorMessage(cause) }),
              });
            })
          )
        ),
      catch: (cause) =>
        cause instanceof SerializedOperationFailureError ||
        cause instanceof SerializedOperationTimeoutError
          ? cause
          : new SerializedOperationFailureError({ cause, message: errorMessage(cause) }),
    });
    const timeout = Effect.gen(function* () {
      yield* Effect.sleep(Duration.millis(options.timeoutMs));
      controller.abort(timeoutError);
      return yield* Effect.fail(timeoutError);
    });
    return Effect.runPromise(Effect.raceFirst(serialized, timeout));
  };

  deps.notifier.subscribe({}, (notification) => {
    const pending = pendingOperations.get(notification.operationId);
    if (!pending) return;
    pendingOperations.delete(notification.operationId);
    if (notification.status === 'succeeded') pending.resolve(notification);
    else
      pending.reject(
        notification.error ??
          new AgentLifecycleCommandFailedError({ message: 'Agent lifecycle command failed' })
      );
  });

  const submit = (
    commandFactory: (operationId: string) => AgentProcessManagerCommand
  ): Promise<AgentOperationResult> => {
    const operationId = randomUUID();
    const completion = new Promise<AgentOperationResult>((resolve, reject) => {
      pendingOperations.set(operationId, { resolve, reject });
    });
    const command = commandFactory(operationId);
    const message = commandMessage(command);
    void Effect.runPromise(
      Effect.gen(function* () {
        const sent = yield* Effect.tryPromise({
          try: () => deps.commandBus.send(message),
          catch: (cause) => new CommandBusSendError({ cause }),
        }).pipe(Effect.result);
        if (sent._tag === 'Success') return;
        const pending = pendingOperations.get(operationId);
        if (!pending) return;
        pendingOperations.delete(operationId);
        pending.reject(sent.failure.cause);
      })
    );
    return completion;
  };

  const rejectWhileResetting = (): Promise<never> =>
    Effect.runPromise(
      Effect.fail(
        new AgentProcessManagerResettingError({
          message: 'Agent process manager is resetting',
        })
      )
    );

  const startAgent = (input: EnsureAgentProcessInput): Promise<AgentOperationResult> => {
    if (resetting) return rejectWhileResetting();
    return runExclusive(input, () =>
      submit((operationId) => ({ operationId, type: 'start', input }))
    );
  };

  const acquireNativeDeliverySlot = (
    input: AcquireNativeDeliverySlotInput
  ): Promise<AgentProcessSlotView | null> =>
    Effect.runPromise(
      // fallow-ignore-next-line complexity
      Effect.gen(function* () {
        yield* assertNotAbortedEffect(input.signal);
        const deadline = Date.now() + input.timeoutMs;

        while (true) {
          yield* assertNotAbortedEffect(input.signal);
          if (deps.execution.isStopRequested(input.chatroomId, input.role)) return null;
          const slot = deps.execution.getSlot(input.chatroomId, input.role);
          if (
            !slot ||
            slot.state === 'idle' ||
            (isSlotRunning(slot.state) && slot.pid === undefined)
          ) {
            return null;
          }
          if (isNativeDeliveryReady(slot)) return slot;
          const remainingMs = deadline - Date.now();
          if (remainingMs <= 0) return null;
          const change = yield* Effect.promise(() =>
            waitForSlotChange(deps.execution, input, remainingMs)
          );
          if (change.kind === 'aborted') {
            return yield* Effect.fail(
              new NativeDeliverySlotAcquisitionCancelledError({
                message: abortMessage(change.reason, 'Native delivery slot acquisition cancelled'),
              })
            );
          }
        }
      })
    );

  const cancelPurgedCommands = (
    purgedMessages: Awaited<ReturnType<AgentProcessCommandBus['purge']>>
  ): Set<string> => {
    const cancelledOperationIds = new Set<string>();
    const cancellationError = new AgentProcessResetCancelledError({
      message: 'Agent process manager reset cancelled the command',
    });

    for (const message of purgedMessages) {
      const operationId = operationIdOf(message);
      cancelledOperationIds.add(operationId);
      deps.notifier.publish({
        eventId: randomUUID(),
        operationId,
        messageId: message.messageId,
        messageGroupId: message.messageGroupId,
        body: message.body,
        status: 'cancelled',
        completedAt: Date.now(),
        receiveCount: message.receiveCount,
        error: cancellationError,
      });
    }

    for (const [operationId, pending] of pendingOperations) {
      if (!cancelledOperationIds.has(operationId)) continue;
      pendingOperations.delete(operationId);
      pending.reject(cancellationError);
    }

    return cancelledOperationIds;
  };

  const runReset = async (
    input: AgentProcessManagerResetInput
  ): Promise<AgentProcessManagerResetResult> => {
    const wasProcessing = processingStarted;
    // Allow lifecycle calls accepted immediately before reset to enqueue
    // before the purge boundary is reached.
    await Promise.resolve();
    if (wasProcessing) await deps.commandBus.stop();

    await deps.execution.reset(input);
    const messageGroupPrefix =
      input.scope === 'chatroom'
        ? `${input.chatroomId}:`
        : `${input.chatroomId}:${input.role.toLowerCase()}`;
    const purgedMessages = await deps.commandBus.purge({
      scope: 'message-group-prefix',
      messageGroupPrefix,
    });
    const cancelledOperationIds = cancelPurgedCommands(purgedMessages);

    if (wasProcessing) deps.commandBus.start();

    return {
      input,
      cancelledOperationIds: [...cancelledOperationIds],
      purgedMessageCount: purgedMessages.length,
    };
  };

  return {
    startAgent,

    stopAgent: (input) => {
      if (resetting) return rejectWhileResetting();
      return runExclusive(input, () =>
        submit((operationId) => ({ operationId, type: 'stop', input }))
      );
    },
    restartAgent: (input) => {
      if (resetting) return rejectWhileResetting();
      return runExclusive(input, () =>
        submit((operationId) => ({ operationId, type: 'restart', input }))
      );
    },
    reset: (input) => {
      // Resets are serialized because each one stops and restarts the shared
      // command bus. Concurrent role stops (for example a team switch) must not
      // fail each other with "reset is already in progress".
      resetting = true;
      pendingResets += 1;
      const previous = resetChain;
      // fallow-ignore-next-line code-duplication
      const run = Effect.runPromise(
        Effect.gen(function* () {
          yield* Effect.promise(() => previous).pipe(Effect.catchCause(() => Effect.void));
          return yield* Effect.tryPromise({
            try: () => runReset(input),
            catch: (cause) => new AgentProcessResetError({ cause, message: errorMessage(cause) }),
          });
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              pendingResets -= 1;
              if (pendingResets === 0) resetting = false;
            })
          )
        )
      );
      resetChain = Effect.runPromise(
        Effect.promise(() => run).pipe(Effect.catchCause(() => Effect.void))
      );
      return run;
    },
    runSerializedForAgent,
    subscribe: (filter, listener) => deps.notifier.subscribe(filter, listener),
    startProcessing: () => {
      processingStarted = true;
      deps.commandBus.start();
    },
    stopProcessing: async () => {
      processingStarted = false;
      await deps.commandBus.stop();
    },
    debugState: () => ({
      processingStarted,
      resetting,
      pendingOperationIds: [...pendingOperations.keys()],
      queuedCommands: deps.commandBus.debugSnapshot?.() ?? [],
    }),
    handleExit: (input) => deps.execution.handleExit(input),
    getSlot: (chatroomId, role, workingDir) =>
      workingDir === undefined
        ? deps.execution.getSlot(chatroomId, role)
        : deps.execution.getSlot(chatroomId, role, workingDir),
    acquireNativeDeliverySlot,
    listActive: () => deps.execution.listActive(),
    clearStuckStoppingSlot: (chatroomId, role, options) =>
      deps.execution.clearStuckStoppingSlot(chatroomId, role, options),
    whenTurnEndsIdle: () => deps.execution.whenTurnEndsIdle(),
    resumeTurnForSlot: (input) => deps.execution.resumeTurnForSlot(input),
    subscribeAgentTurnEnded: (handler) => deps.execution.subscribeAgentTurnEnded(handler),
    subscribeAgentStarted: (handler) => deps.execution.subscribeAgentStarted(handler),
    subscribeAgentSessionLost: (handler) => deps.execution.subscribeAgentSessionLost(handler),
    subscribeAgentTurnProgress: (handler) => deps.execution.subscribeAgentTurnProgress(handler),
  };
}
