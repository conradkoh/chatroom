import type { AgentStopScope } from '@workspace/shared/domain/agent-stop-command';

import { stopAgentConfirmed, type StopAgentConfirmedDeps } from './stop-agent-confirmed.js';
import { AgentStopError } from '../entities/agent-stop.js';
import type {
  AgentStopTargetDescriptor,
  AgentStopOutcome,
  AgentStopReason,
} from '../entities/agent-stop.js';

export interface AgentStopScopeBarrierPort {
  acquire(chatroomId: string): Promise<() => void>;
}
export interface StopAgentTargetsResult {
  targets: {
    target: AgentStopTargetDescriptor;
    outcome: AgentStopOutcome;
    lifecycleWarning?: string | undefined;
  }[];
  failures: { target: AgentStopTargetDescriptor; error: unknown }[];
}
export interface StopAgentTargetsDeps extends StopAgentConfirmedDeps {
  barrier: AgentStopScopeBarrierPort;
  machineId: string;
  /** Per-target budget for the scoped stop fan-out before force-kill (ms). */
  stopTimeoutMs: number;
  buildRevisionKey: (target: AgentStopTargetDescriptor) => string;
}
// fallow-ignore-next-line unused-export
export async function stopAgentTargets(
  deps: StopAgentTargetsDeps,
  args: {
    chatroomId: string;
    scope: AgentStopScope;
    reason: AgentStopReason;
    targets?: AgentStopTargetDescriptor[] | undefined;
  }
): Promise<StopAgentTargetsResult> {
  const release = await deps.barrier.acquire(args.chatroomId);
  try {
    const targets = args.targets ?? [];
    const outcomes: StopAgentTargetsResult['targets'] = [];
    const failures: StopAgentTargetsResult['failures'] = [];
    await Promise.all(
      targets.map(async (target) => {
        try {
          const outcome = await stopAgentConfirmed(deps, {
            target,
            reason: args.reason,
            revisionKey: deps.buildRevisionKey(target),
            timeoutMs: deps.stopTimeoutMs,
          });
          outcomes.push({ target, outcome });
        } catch (error) {
          if (error instanceof AgentStopError && error.code === 'lifecycle_delivery_failed') {
            outcomes.push({
              target,
              outcome: { kind: 'stopped', pid: target.pid, termination: 'graceful' },
              lifecycleWarning: error.message,
            });
            return;
          }
          failures.push({ target, error });
        }
      })
    );
    return { targets: outcomes, failures };
  } finally {
    release();
  }
}
