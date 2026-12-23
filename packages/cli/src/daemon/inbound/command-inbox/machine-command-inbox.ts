/**
 * Claimed machine commands are queued by concurrency key, then run and acknowledged in order.
 *
 * - Agent commands (those with chatroomId, role and workingDir) serialize per chatroom, role and
 *   workingDir. They also wait for the machine-wide tail, so a running machine command blocks them.
 * - Every other command runs on one machine-wide tail, and waits for all workspace tails.
 *
 * A command is acknowledged after `onClaimed` resolves. Its lease renewal runs until then.
 * Claiming waits for `readiness`: an acknowledged claim is deleted, so a claim taken while the
 * daemon cannot run commands would be consumed without effect.
 *
 * The inbox is claimed in batches with `claimNextBatch`. A short batch ends the drain loop.
 * An older backend without `claimNextBatch` latches to single `claimNext` calls.
 *
 * Only legacy rows without a stream position reach this loop. Start, restart, and stop
 * commands carry a shared machine `seq` and arrive on the machine action stream instead.
 *
 * A claim error schedules a retry after `MACHINE_COMMAND_DRAIN_RETRY_MS`. The retry does not
 * depend on a watch nudge: a watch result can stay unchanged while the claim fails.
 *
 * A claimed command that runs longer than `MACHINE_COMMAND_HANDLER_TIMEOUT_MS` releases its tail
 * without acknowledgement. Lease renewal stops, so lease recovery re-queues the row. The drain
 * retries every `MACHINE_COMMAND_DRAIN_RETRY_MS` until `MACHINE_COMMAND_HANDLER_RECOVERY_WINDOW_MS`
 * ends.
 */

import {
  MACHINE_COMMAND_CLAIM_BATCH_SIZE,
  MACHINE_COMMAND_DRAIN_RETRY_MS,
  MACHINE_COMMAND_HANDLER_RECOVERY_WINDOW_MS,
  MACHINE_COMMAND_HANDLER_TIMEOUT_MS,
  MACHINE_COMMAND_LEASE_RENEWAL_INTERVAL_MS,
} from '@workspace/backend/config/reliability.js';
import type { FunctionReturnType } from 'convex/server';
import type { SessionId } from 'convex-helpers/server/sessions';

import { api, type Id } from '../../../api.js';
import type { ClaimedMachineCommand } from '../../domain/entities/claimed-machine-command.js';
import type {
  CommandHandler,
  InboundReadiness,
  InboundSourceDeps,
  InboundSourceHandle,
} from '../contract.js';

type RawClaimedMachineCommand = FunctionReturnType<
  typeof api.daemon.machineCommandInbox.claimNextBatch
>[number];

/** Replaces Convex `Id<Table>` brands with `string`; literal unions stay literal. */
type Debraid<T> = T extends { __tableName: string }
  ? string
  : T extends object
    ? { [K in keyof T]: Debraid<T[K]> }
    : T;

/** Compile-time assertion helper; a false condition fails the type check. */
type WireCompatible<T extends true> = T;

/**
 * Wire compatibility check: the domain entity accepts every command the backend claims.
 * A change to the backend payload fails here until `domain/entities/claimed-machine-command.ts`
 * matches it.
 */
type _DomainAcceptsWireClaim = WireCompatible<
  Debraid<RawClaimedMachineCommand> extends ClaimedMachineCommand ? true : false
>;

/** The domain command types match the wire command types exactly. */
type _CommandTypesMatchWire = WireCompatible<
  [RawClaimedMachineCommand['type']] extends [ClaimedMachineCommand['type']]
    ? [ClaimedMachineCommand['type']] extends [RawClaimedMachineCommand['type']]
      ? true
      : false
    : false
>;

/**
 * One claim round trip: the claimed rows, and `drained` when the answer was
 * shorter than the size asked for, which ends the drain loop.
 */
type ClaimStep = { claimed: ClaimedMachineCommand[]; drained: boolean };

const MACHINE_COMMAND_KEY = '__machine__';

/** Agent lifecycle commands serialize per chatroom/role/workspace, not workspace-wide. */
// fallow-ignore-next-line complexity
function getMachineCommandConcurrencyKey(command: ClaimedMachineCommand): string {
  if (
    'chatroomId' in command &&
    typeof command.chatroomId === 'string' &&
    'role' in command &&
    typeof command.role === 'string' &&
    'workingDir' in command &&
    typeof command.workingDir === 'string'
  ) {
    return `agent:${command.chatroomId}:${command.role.toLowerCase()}:${command.workingDir}`;
  }
  return MACHINE_COMMAND_KEY;
}

/** True when the backend does not expose `claimNextBatch` (a backend older than this CLI). */
function isMissingClaimBatchError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Could not find public function|is not a function|No such function/i.test(message);
}

/**
 * Races one claimed command run against `MACHINE_COMMAND_HANDLER_TIMEOUT_MS`.
 *
 * On timeout `onTimeout` runs and the returned promise resolves. The run stays abandoned and keeps
 * going: at-least-once delivery is accepted and stop handlers are idempotent. The abandoned run
 * never surfaces as an unhandled rejection. On a rejection inside the timeout, the error propagates
 * to the caller.
 */
async function raceWithHandlerTimeout(work: Promise<void>, onTimeout: () => void): Promise<void> {
  void work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      onTimeout();
      resolve();
    }, MACHINE_COMMAND_HANDLER_TIMEOUT_MS);
    timer.unref?.();
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Watches for lightweight nudges and dispatches claimed commands by agent. */
export function startMachineCommandInbox(
  deps: InboundSourceDeps,
  readiness: InboundReadiness,
  onClaimed: CommandHandler<ClaimedMachineCommand>
): InboundSourceHandle {
  let draining = false;
  let queued = false;
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryWindowUntil: number | undefined;
  let machineTail = Promise.resolve();
  const workspaceTails = new Map<string, Promise<void>>();
  // Convex session args are strings outside the server; brand once at the boundary.
  const sessionId = deps.sessionId as SessionId;

  const scheduleRetry = (): void => {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void drain();
    }, MACHINE_COMMAND_DRAIN_RETRY_MS);
    retryTimer.unref?.();
  };

  const enqueueClaimed = (claimed: ClaimedMachineCommand): void => {
    const key = getMachineCommandConcurrencyKey(claimed);
    const previousMachine = machineTail;
    const previousWorkspace = workspaceTails.get(key) ?? Promise.resolve();
    const previous =
      key === MACHINE_COMMAND_KEY
        ? Promise.all([previousMachine, ...workspaceTails.values()])
        : Promise.all([previousMachine, previousWorkspace]);
    const renewTimer = setInterval(() => {
      void deps.wsClient
        .mutation(api.daemon.machineCommandInbox.renewClaim, {
          sessionId,
          commandId: claimed.commandId as Id<'chatroom_machineCommandInbox'>,
        })
        .catch(() => undefined);
    }, MACHINE_COMMAND_LEASE_RENEWAL_INTERVAL_MS);
    const task = previous
      .then(async () => {
        let timedOut = false;
        const run = (async () => {
          await onClaimed(claimed);
          if (timedOut) return;
          await deps.wsClient.mutation(api.daemon.machineCommandInbox.acknowledge, {
            sessionId,
            commandId: claimed.commandId as Id<'chatroom_machineCommandInbox'>,
          });
        })();
        await raceWithHandlerTimeout(run, () => {
          timedOut = true;
          console.warn(
            `[daemon] machine command ${claimed.commandId} timed out after ${MACHINE_COMMAND_HANDLER_TIMEOUT_MS}ms`
          );
          retryWindowUntil = Date.now() + MACHINE_COMMAND_HANDLER_RECOVERY_WINDOW_MS;
          scheduleRetry();
        });
      })
      .catch((error) => {
        console.warn(`[daemon] machine command ${claimed.commandId} failed: ${String(error)}`);
      })
      // Lease renewal lasts for the run, and stops as soon as the run settles or times out.
      .finally(() => clearInterval(renewTimer));

    if (key === MACHINE_COMMAND_KEY) machineTail = task;
    else workspaceTails.set(key, task);

    void task.finally(() => {
      if (key !== MACHINE_COMMAND_KEY && workspaceTails.get(key) === task) {
        workspaceTails.delete(key);
      }
    });
  };

  const args = { sessionId, machineId: deps.machineId };
  /** An older backend has no `claimNextBatch`: keep single claims for this process. */
  let batchClaimSupported = true;

  const claimPending = async (): Promise<ClaimStep> => {
    if (batchClaimSupported) {
      try {
        const claimed = await deps.wsClient.mutation(
          api.daemon.machineCommandInbox.claimNextBatch,
          { ...args, limit: MACHINE_COMMAND_CLAIM_BATCH_SIZE }
        );
        return { claimed, drained: claimed.length < MACHINE_COMMAND_CLAIM_BATCH_SIZE };
      } catch (error) {
        if (!isMissingClaimBatchError(error)) throw error;
        batchClaimSupported = false;
      }
    }
    const claimed = await deps.wsClient.mutation(api.daemon.machineCommandInbox.claimNext, args);
    return { claimed: claimed ? [claimed] : [], drained: claimed === null };
  };

  // fallow-ignore-next-line complexity
  const drain = async () => {
    if (stopped || draining) {
      queued = true;
      return;
    }
    if (!readiness.isReady()) return;
    draining = true;
    let failed = false;
    try {
      do {
        queued = false;
        while (readiness.isReady()) {
          const step = await claimPending();
          for (const claimed of step.claimed) enqueueClaimed(claimed);
          if (step.drained) break;
        }
      } while (queued && !stopped);
    } catch (error) {
      console.warn(`[daemon] machine-command-inbox drain failed: ${String(error)}`);
      failed = true;
    } finally {
      draining = false;
      const recoveryPending = retryWindowUntil !== undefined && Date.now() < retryWindowUntil;
      if (!recoveryPending) retryWindowUntil = undefined;
      if (failed || recoveryPending) scheduleRetry();
    }
  };
  const unsub = deps.wsClient.onUpdate(
    api.daemon.machineCommandInbox.watchNext,
    args,
    (result) => {
      if (result?.commandId) void drain();
    },
    (err) => console.warn(`[daemon] machine-command-inbox watch error: ${String(err)}`)
  );
  // watchNext nudges on change, not on readiness: rows queued before readiness are claimed here.
  const unsubReady = readiness.onReady(() => void drain());
  void drain();
  return {
    async stop() {
      stopped = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      unsub();
      unsubReady();
    },
  };
}
