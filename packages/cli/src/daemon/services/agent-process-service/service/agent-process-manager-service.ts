import { randomUUID } from 'node:crypto';

import { DaemonStartReasonCode } from '@workspace/backend/src/domain/entities/agent.js';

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
  AgentConfigOverrides,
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
  startAgent(
    input: EnsureAgentProcessInput,
    overrides?: AgentConfigOverrides
  ): Promise<AgentOperationResult>;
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

const NATIVE_DELIVERY_SLOT_WAIT_MS = 120_000;
const SLOT_CHANGE_POLL_MS = 100;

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

function isReplaceableLiveSlot(
  execution: AgentProcessManagerExecutionPort,
  input: AcquireNativeDeliverySlotInput,
  slot: AgentProcessSlotView | undefined,
  expectedPid: number
): slot is AgentProcessSlotView {
  return (
    slot !== undefined &&
    isSlotRunning(slot.state) &&
    slot.pid === expectedPid &&
    !execution.isStopRequested(input.chatroomId, input.role, undefined, input.workingDir)
  );
}

/** True when the live slot's runtime identity conflicts with the requested config. */
// fallow-ignore-next-line complexity
function hasDeliveryConfigMismatch(
  slot: DeliverySlotCandidate,
  input: EnsureAgentProcessInput
): boolean {
  return (
    (slot.harness !== undefined && slot.harness !== input.agentHarness) ||
    (slot.workingDir !== undefined &&
      normalizeWorkingDir(slot.workingDir) !== normalizeWorkingDir(input.workingDir)) ||
    (slot.model !== undefined && input.model !== undefined && slot.model !== input.model)
  );
}

function normalizeWorkingDir(workingDir: string): string {
  return workingDir.trim().replace(/[/\\\\]+$/, '');
}

async function awaitWithinDeadline<T>(
  operation: Promise<T>,
  remainingMs: number,
  signal: AbortSignal | undefined
): Promise<T> {
  assertNotAborted(signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('native_delivery_slot_timeout')), remainingMs);
  });
  const aborted = signal
    ? new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason ?? new Error('cancelled')), {
          once: true,
        });
      })
    : undefined;
  try {
    return await Promise.race([operation, timeout, ...(aborted ? [aborted] : [])]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason ?? new Error('Native delivery slot acquisition cancelled');
  }
}

/** Applies caller-supplied harness/model overrides on top of the resolved config. */
function applyAgentConfigOverrides(input: AcquireNativeDeliverySlotInput): EnsureAgentProcessInput {
  const { overrides, timeoutMs: _timeoutMs, signal: _signal, ...processInput } = input;
  if (!overrides) return processInput;
  return {
    ...processInput,
    agentHarness: (overrides.agentHarness ??
      processInput.agentHarness) as EnsureAgentProcessInput['agentHarness'],
    ...(overrides.model === undefined ? {} : { model: overrides.model }),
  };
}

function waitForSlotChange(
  execution: AgentProcessManagerExecutionPort,
  input: AcquireNativeDeliverySlotInput,
  remainingMs: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribeStarted();
      unsubscribeTurnEnded();
      unsubscribeSessionLost();
      input.signal?.removeEventListener('abort', onAbort);
      if (error !== undefined) reject(error);
      else resolve();
    };
    const matches = (event: { chatroomId: string; role: string }) =>
      event.chatroomId === input.chatroomId &&
      event.role.toLowerCase() === input.role.toLowerCase();
    const onStarted = async (event: { chatroomId: string; role: string }) => {
      if (matches(event)) finish();
    };
    const onTurnEnded = async (event: { chatroomId: string; role: string }) => {
      if (matches(event)) finish();
    };
    const onSessionLost = (event: { chatroomId: string; role: string }) => {
      if (matches(event)) finish();
    };
    const onAbort = () =>
      finish(input.signal?.reason ?? new Error('Native delivery slot acquisition cancelled'));
    const unsubscribeStarted = execution.subscribeAgentStarted(onStarted);
    const unsubscribeTurnEnded = execution.subscribeAgentTurnEnded(onTurnEnded);
    const unsubscribeSessionLost = execution.subscribeAgentSessionLost(onSessionLost);
    const timer = setTimeout(finish, Math.min(remainingMs, SLOT_CHANGE_POLL_MS));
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
      return Promise.reject(new Error('Serialized agent operation timeout must be positive'));
    }

    const controller = new AbortController();
    const timeoutError = new Error('Serialized agent operation timed out');
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const serializedPromise = runExclusive(key, async () => {
      if (controller.signal.aborted) throw controller.signal.reason ?? timeoutError;
      return operation(
        {
          probeStart: async (input, signal) => {
            if (signal.aborted) throw signal.reason ?? new Error('Agent operation cancelled');
            return deps.execution.probeStart(input);
          },
          startAgent: async (input, signal) => {
            if (signal.aborted) throw signal.reason ?? new Error('Agent operation cancelled');
            const result = await deps.execution.ensureRunning(input);
            assertStartSucceeded(result);
            return result;
          },
          stopAgent: async (input, signal) => {
            if (signal.aborted) throw signal.reason ?? new Error('Agent operation cancelled');
            const result = await deps.execution.stop(input);
            assertStopSucceeded(result);
            return result;
          },
        },
        { signal: controller.signal }
      );
    });
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort(timeoutError);
        reject(timeoutError);
      }, options.timeoutMs);
    });
    return Promise.race([serializedPromise, timeoutPromise]).finally(() => {
      if (timeoutId) clearTimeout(timeoutId);
    });
  };

  deps.notifier.subscribe({}, (notification) => {
    const pending = pendingOperations.get(notification.operationId);
    if (!pending) return;
    pendingOperations.delete(notification.operationId);
    if (notification.status === 'succeeded') pending.resolve(notification);
    else pending.reject(notification.error ?? new Error('Agent lifecycle command failed'));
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
    void deps.commandBus.send(message).catch((error: unknown) => {
      const pending = pendingOperations.get(operationId);
      if (!pending) return;
      pendingOperations.delete(operationId);
      pending.reject(error);
    });
    return completion;
  };

  const startAgent = (
    input: EnsureAgentProcessInput,
    overrides?: AgentConfigOverrides
  ): Promise<AgentOperationResult> => {
    const effectiveInput =
      overrides === undefined ? input : applyAgentConfigOverrides({ ...input, overrides });
    if (resetting) return Promise.reject(new Error('Agent process manager is resetting'));
    return runExclusive(effectiveInput, () =>
      submit((operationId) => ({ operationId, type: 'start', input: effectiveInput }))
    );
  };

  // fallow-ignore-next-line complexity
  const acquireNativeDeliverySlot = async (
    input: AcquireNativeDeliverySlotInput
  ): Promise<AgentProcessSlotView | null> => {
    assertNotAborted(input.signal);
    const effectiveInput = applyAgentConfigOverrides(input);
    const deadline = Date.now() + (input.timeoutMs ?? NATIVE_DELIVERY_SLOT_WAIT_MS);
    let warnedConfigMismatch = false;
    let lastRestartPid: number | undefined;

    while (true) {
      assertNotAborted(input.signal);
      if (
        deps.execution.isStopRequested(input.chatroomId, input.role, undefined, input.workingDir)
      ) {
        return null;
      }
      const slot = deps.execution.getSlot(input.chatroomId, input.role, input.workingDir);
      if (!slot || slot.state === 'idle' || (isSlotRunning(slot.state) && slot.pid === undefined)) {
        return null;
      }

      if (isSlotRunning(slot.state) && slot.pid !== undefined) {
        if (!hasDeliveryConfigMismatch(slot, effectiveInput) && isNativeDeliveryReady(slot)) {
          return slot;
        }

        if (hasDeliveryConfigMismatch(slot, effectiveInput) && slot.pid !== lastRestartPid) {
          if (!warnedConfigMismatch) {
            console.warn(
              `[AgentProcessManager] delivery slot config mismatch for ${input.role}@${input.chatroomId}; restarting with requested config (harness=${effectiveInput.agentHarness})`
            );
            warnedConfigMismatch = true;
          }
          const remainingMs = deadline - Date.now();
          if (remainingMs <= 0) throw new Error('native_delivery_slot_timeout');
          const expectedPid = slot.pid;
          const replacementInput = { ...effectiveInput, reason: DaemonStartReasonCode.RESPAWN };
          const replacement = await awaitWithinDeadline(
            runSerializedForAgent(
              { chatroomId: input.chatroomId, role: input.role, workingDir: input.workingDir },
              { timeoutMs: remainingMs },
              async (ops, context) => {
                const current = deps.execution.getSlot(
                  input.chatroomId,
                  input.role,
                  input.workingDir
                );
                if (!isReplaceableLiveSlot(deps.execution, input, current, expectedPid)) {
                  return false;
                }
                const probe = await ops.probeStart(replacementInput, context.signal);
                if (!probe.ok) {
                  console.warn(
                    `[AgentProcessManager] delivery replacement refused for ${input.role}@${input.chatroomId}: ${probe.result.error ?? 'start_rejected'}`
                  );
                  return false;
                }
                await ops.stopAgent(
                  {
                    chatroomId: input.chatroomId,
                    role: input.role,
                    reason: DaemonStartReasonCode.RESPAWN,
                    pid: expectedPid,
                    workingDir: input.workingDir,
                  },
                  context.signal
                );
                await ops.startAgent(replacementInput, context.signal);
                return true;
              }
            ),
            remainingMs,
            input.signal
          );
          if (!replacement) return null;
          lastRestartPid = expectedPid;
        }
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) throw new Error('native_delivery_slot_timeout');
      await waitForSlotChange(deps.execution, input, remainingMs);
    }
  };

  const cancelPurgedCommands = (
    purgedMessages: Awaited<ReturnType<AgentProcessCommandBus['purge']>>
  ): Set<string> => {
    const cancelledOperationIds = new Set<string>();
    const cancellationError = new Error('Agent process manager reset cancelled the command');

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
      if (resetting) return Promise.reject(new Error('Agent process manager is resetting'));
      return runExclusive(input, () =>
        submit((operationId) => ({ operationId, type: 'stop', input }))
      );
    },
    restartAgent: (input) => {
      if (resetting) return Promise.reject(new Error('Agent process manager is resetting'));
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
      const run = resetChain.then(() => runReset(input));
      resetChain = run.then(
        () => undefined,
        () => undefined
      );
      return run.finally(() => {
        pendingResets -= 1;
        if (pendingResets === 0) resetting = false;
      });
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
