import { buildAgentStopTargetKey } from '@workspace/shared/domain/agent-stop-command';
import { Cause, Data, Effect } from 'effect';

import { isProcessAlive } from '../../../../infrastructure/deps/process.js';
import type { AgentHarness } from '../../../../infrastructure/machine/types.js';
import type { Signals } from '../../../../infrastructure/types/signals.js';
import {
  buildExitedLifecycleFact,
  type AgentExitAuditArgs,
  type AgentLifecycleFact,
} from '../../../domain/entities/agent-lifecycle-fact.js';
import type {
  AgentStopOutcome,
  AgentStopReason,
  AgentStopTargetDescriptor,
} from '../../../domain/entities/agent-stop.js';
import { AgentStopError } from '../../../domain/entities/agent-stop.js';
import {
  stopAgentConfirmed,
  type StopAgentConfirmedDeps,
} from '../../../domain/usecase/stop-agent-confirmed.js';
import { logDaemonAuditEvent } from '../../../infrastructure/event-stream/daemon-event-emitter.js';
import type { RemoteAgentService } from '../../../infrastructure/local/harness/services/remote-agent-service.js';

export interface ConfirmedStopAdapterDeps {
  machineId: string;
  sessionId: string;
  agentServices: Map<string, RemoteAgentService>;
  processes: { kill: (pid: number, signal?: number | Signals) => void };
  lifecycleOutbox: { enqueue: (fact: AgentLifecycleFact) => Promise<{ success: boolean }> };
  logEvent: (event: Record<string, unknown>) => Promise<void>;
  clock: { now: () => number };
  killProcessWithFallback: (pid: number) => Promise<void>;
  /**
   * Verify liveness for a marked stop proof. Signal 0 success is live, ESRCH is
   * absent, and every other error (notably EPERM) throws so an uncertain probe
   * can never acknowledge a stop. Ordinary stops keep the best-effort probe.
   */
  strictLiveness?: boolean | undefined;
}

/** A strict OS liveness probe failed with a value other than ESRCH. */
class ProcessLivenessProbeError extends Data.TaggedError('ProcessLivenessProbeError')<{
  readonly cause: unknown;
}> {}

/** Recording the confirmed agent stop audit event rejected. */
class ConfirmedStopAuditError extends Data.TaggedError('ConfirmedStopAuditError')<{
  readonly cause: unknown;
}> {}

/** Strict OS liveness probe shared by exact execution and final verification. */
// fallow-ignore-next-line complexity
export function isProcessAliveStrict(
  kill: (pid: number, signal?: number | Signals) => void,
  pid: number
): boolean {
  const exit = Effect.runSyncExit(
    Effect.try({
      try: () => {
        kill(pid, 0);
        return true;
      },
      catch: (cause) => new ProcessLivenessProbeError({ cause }),
    })
  );
  if (exit._tag === 'Success') return exit.value;
  const error = Cause.squash(exit.cause);
  const cause = error instanceof ProcessLivenessProbeError ? error.cause : error;
  if ((cause as NodeJS.ErrnoException).code === 'ESRCH') return false;
  // Caller-facing contract: an uncertain probe throws so a stop cannot be acknowledged.
  throw cause;
}

export function buildStopTargetDescriptor(args: {
  machineId: string;
  chatroomId: string;
  role: string;
  pid: number;
  agentHarness: AgentHarness;
  workingDir?: string | undefined;
}): AgentStopTargetDescriptor {
  return { ...args, targetKey: buildAgentStopTargetKey(args) };
}

export function createStopAgentConfirmedDeps(
  deps: ConfirmedStopAdapterDeps
): StopAgentConfirmedDeps {
  return {
    liveness: {
      isAlive: (pid) =>
        deps.strictLiveness
          ? isProcessAliveStrict(deps.processes.kill, pid)
          : isProcessAlive(deps.processes.kill, pid),
    },
    harnessStop: {
      stop: async (target) => {
        const service = deps.agentServices.get(target.agentHarness);
        if (service) {
          await service.stop(target.pid);
          service.untrack(target.pid);
          return;
        }
        await deps.killProcessWithFallback(target.pid);
      },
    },
    lifecycle: {
      enqueueExitedFact: async ({ target, reason, revisionKey }) => {
        const exitArgs: AgentExitAuditArgs = {
          sessionId: deps.sessionId,
          machineId: deps.machineId,
          chatroomId: target.chatroomId,
          role: target.role,
          pid: target.pid,
          stopReason: reason,
          agentHarness: target.agentHarness,
        };
        void Effect.runPromise(
          Effect.tryPromise({
            try: () => logDaemonAuditEvent(deps.logEvent, { type: 'agent.exited', ...exitArgs }),
            catch: (cause) => new ConfirmedStopAuditError({ cause }),
          }).pipe(
            Effect.catchCause((cause) => {
              const error = Cause.squash(cause);
              const detail = error instanceof ConfirmedStopAuditError ? error.cause : error;
              return Effect.sync(() =>
                console.warn('[daemon] Failed to log confirmed agent stop', detail)
              );
            })
          )
        );
        // Confirm local persistence; backend delivery is retried independently.
        const result = await deps.lifecycleOutbox.enqueue({
          kind: 'exited',
          chatroomId: target.chatroomId,
          role: target.role,
          pid: target.pid,
          stopReason: reason,
          agentHarness: target.agentHarness,
          revisionKey,
          emittedAt: deps.clock.now(),
        });
        if (!result?.success)
          throw new AgentStopError(
            'lifecycle_delivery_failed',
            'Lifecycle outbox persistence failed'
          );
      },
    },
    forceKill: {
      forceKill: async (target) => {
        await deps.killProcessWithFallback(target.pid);
        deps.agentServices.get(target.agentHarness)?.untrack(target.pid);
      },
    },
  };
}

export async function runConfirmedStop(args: {
  deps: ConfirmedStopAdapterDeps;
  target: AgentStopTargetDescriptor;
  reason: AgentStopReason;
  timeoutMs?: number | undefined;
}): Promise<AgentStopOutcome> {
  const exitArgs: AgentExitAuditArgs = {
    sessionId: args.deps.sessionId,
    machineId: args.deps.machineId,
    chatroomId: args.target.chatroomId,
    role: args.target.role,
    pid: args.target.pid,
    stopReason: args.reason,
    agentHarness: args.target.agentHarness,
  };
  const revisionKey = buildExitedLifecycleFact(exitArgs, args.deps.clock.now()).revisionKey;
  return stopAgentConfirmed(createStopAgentConfirmedDeps(args.deps), {
    target: args.target,
    reason: args.reason,
    revisionKey,
    timeoutMs: args.timeoutMs,
  });
}
