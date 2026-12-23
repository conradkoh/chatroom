import { validateTargetDelivery } from './handoff-target-delivery.js';
import { api } from '../../../../api.js';
import {
  parseCliTaskReadResult,
  type CliTaskReadRequest,
  type CliTaskReadResult,
  type HandoffGatewayOps,
  type HandoffResult,
  type TaskReadGatewayOps,
  type TaskReadStatus,
} from '../../../../infrastructure/cli-gateway/contract.js';
import type { BackendOps } from '../../../../infrastructure/deps/index.js';
import { commitHandoff, type SenderAgentSnapshot } from '../../../domain/usecase/commit-handoff.js';
import type { LocalTaskStartOutcome } from '../../../infrastructure/inbox/task-state-repository.js';
import type { TaskDeliverySnapshotStore, TaskService } from '../../service-interfaces.js';

export type CliGatewayLog = { timestamp: number; message: string };

/** Durable gateway log store port. The daemon backs it with the log server. */
export interface CliGatewayLogStore {
  append(entry: CliGatewayLog): void;
  /** Newest entries last. */
  list(limit: number): readonly CliGatewayLog[];
}

export interface CliGatewayService extends HandoffGatewayOps, TaskReadGatewayOps {
  debugState(): { port: number; logs: readonly CliGatewayLog[] };
}

/** Narrow task-service surface the gateway uses for its CLI requests. */
type CliGatewayTaskService = Pick<
  TaskService,
  'recordHandoffOutcome' | 'loadAssignedTaskForAction' | 'startTask' | 'completeActiveTasksForRole'
> &
  Partial<Pick<TaskService, 'listTasksForRole' | 'notifyHandoffCommitted'>>;

/** Task status a read returns: a local start or an existing start is in_progress. */
function statusAfterStart(
  viewStatus: TaskReadStatus,
  outcome: LocalTaskStartOutcome
): TaskReadStatus {
  if (outcome.kind === 'started' || outcome.kind === 'already-started') return 'in_progress';
  return viewStatus;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Daemon-side CLI gateway: owns the gateway log store, the debug state, the
 * handoff commit, and the task-read start transition for a placed role.
 */
export function createCliGatewayService(deps: {
  backend: BackendOps;
  port: number;
  machineId: string;
  /** Deployment this daemon reads; the staged prompt names the same backend. */
  convexUrl: string;
  snapshots: TaskDeliverySnapshotStore;
  taskService: CliGatewayTaskService;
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
  /** Durable log store; when absent the debug state lists the in-memory ring. */
  logStore?: CliGatewayLogStore | undefined;
}): CliGatewayService {
  const logs: CliGatewayLog[] = [];
  const writeLog = (message: string) => {
    const entry = { timestamp: Date.now(), message };
    logs.push(entry);
    if (logs.length > 100) logs.shift();
    deps.logStore?.append(entry);
    (deps.log ?? console.log)(`[CliGateway:${message}]`);
  };

  /**
   * Reads the task view without a backend status change, then starts the task
   * locally and queues its in_progress projection fact. A duplicate read of an
   * in_progress task queues no second fact.
   */
  const taskRead = async (args: CliTaskReadRequest): Promise<CliTaskReadResult> => {
    writeLog(`request task-read chatroom=${args.chatroomId} role=${args.role} task=${args.taskId}`);
    let view: CliTaskReadResult;
    try {
      view = parseCliTaskReadResult(
        await deps.backend.query(api.tasks.getTaskReadView, {
          sessionId: args.sessionId,
          chatroomId: args.chatroomId,
          role: args.role,
          taskId: args.taskId,
        })
      );
    } catch (error) {
      writeLog(`task-read failure=${errorMessage(error)}`);
      throw error;
    }
    const outcome = deps.taskService.startTask({
      chatroomId: args.chatroomId,
      role: args.role,
      taskId: args.taskId,
    });
    writeLog(
      `task-service start chatroom=${args.chatroomId} role=${args.role} task=${args.taskId} outcome=${outcome.kind}`
    );
    return { ...view, status: statusAfterStart(view.status, outcome) };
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
    taskRead,
    debugState: () => ({
      port: deps.port,
      logs: deps.logStore ? deps.logStore.list(100) : [...logs],
    }),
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
