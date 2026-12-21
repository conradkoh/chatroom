import { validateTargetDelivery } from './handoff-target-delivery.js';
import { api } from '../../../../api.js';
import type { HandoffGatewayOps, HandoffResult } from '../../../../commands/handoff/deps.js';
import type { BackendOps } from '../../../../infrastructure/deps/index.js';
import { commitHandoff, type SenderAgentSnapshot } from '../../../domain/usecase/commit-handoff.js';
import type { TaskDeliverySnapshotStore, TaskService } from '../../service-interfaces.js';

export type CliGatewayLog = { timestamp: number; message: string };

type HandoffArgs = Parameters<HandoffGatewayOps['handoff']>[0];

export interface CliGatewayService {
  handoff(args: HandoffArgs): Promise<HandoffResult>;
  debugState(): { port: number; logs: readonly CliGatewayLog[] };
}

/** Narrow task-service surface the gateway uses after a handoff commits. */
type HandoffGatewayTaskService = Pick<
  TaskService,
  'recordHandoffOutcome' | 'loadAssignedTaskForAction'
> &
  Partial<Pick<TaskService, 'listTasksForRole' | 'notifyHandoffCommitted'>>;

/**
 * Daemon-side CLI gateway: owns the handoff log ring and the debug state, and
 * delegates one handoff commit to the `commit-handoff` use case.
 */
export function createCliGatewayService(deps: {
  backend: BackendOps;
  port: number;
  machineId: string;
  /** Deployment this daemon reads; the staged prompt names the same backend. */
  convexUrl: string;
  snapshots: TaskDeliverySnapshotStore;
  taskService: HandoffGatewayTaskService;
  /**
   * In-process target wake after a committed handoff with a staged snapshot.
   * Default off; the Convex inbox wake remains active in both modes.
   */
  localHandoffWake?: boolean | undefined;
  /**
   * Resolves the sender's live harness/model for a handoff. May return undefined.
   * If it throws, the handoff still proceeds without a snapshot.
   */
  resolveSenderAgent: (chatroomId: string, role: string) => SenderAgentSnapshot | undefined;
  log?: (message: string) => void;
}): CliGatewayService {
  const logs: CliGatewayLog[] = [];
  const writeLog = (message: string) => {
    logs.push({ timestamp: Date.now(), message });
    if (logs.length > 100) logs.shift();
    (deps.log ?? console.log)(`[CliGateway:${message}]`);
  };
  return {
    handoff: (args) =>
      commitHandoff(
        {
          machineId: deps.machineId,
          convexUrl: deps.convexUrl,
          localHandoffWake: deps.localHandoffWake,
          commitBackend: (payload) =>
            deps.backend.mutation(api.messages.handoff, payload) as Promise<HandoffResult>,
          resolveSenderAgent: deps.resolveSenderAgent,
          validateTargetDelivery,
          snapshots: deps.snapshots,
          taskService: deps.taskService,
          writeLog,
        },
        args
      ),
    debugState: () => ({ port: deps.port, logs: [...logs] }),
  };
}

/**
 * Maps a live agent slot to the snapshot stored on the handoff. Undefined when the
 * slot has no harness (never started, or reset to idle). Model is omitted when unset.
 */
export function snapshotSenderAgent(
  slot: { harness?: string | undefined; model?: string | undefined } | undefined
): SenderAgentSnapshot | undefined {
  if (!slot?.harness) return undefined;
  return slot.model ? { harness: slot.harness, model: slot.model } : { harness: slot.harness };
}
