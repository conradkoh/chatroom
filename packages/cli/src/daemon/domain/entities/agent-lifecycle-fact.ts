// fallow-ignore-file code-duplication complexity
import type {
  AgentLaunchConfiguration,
  CurrentSpawnedFact,
  LegacySpawnedFact,
  TaskReadFact,
} from '@workspace/backend/convex/validators/agent_lifecycle_fact.js';

import { decodedAgentLifecycleFactSchema } from './agent-lifecycle-fact-schema.js';

/**
 * Local optional fields keep the CLI's existing `| undefined` semantics: the
 * Convex-inferred shape is stricter under `exactOptionalPropertyTypes`, while
 * producers and the Zod read boundary both pass explicit `undefined`.
 */
type LocalLaunchConfiguration = Omit<AgentLaunchConfiguration, 'model'> & {
  model?: string | undefined;
};

/**
 * The produced current spawn carries the exact configuration that passed
 * pre-spawn authorization. Only the room id is widened to a plain string so the
 * CLI can name an arbitrary room before the Convex boundary brands it.
 */
type LocalCurrentSpawn = Omit<
  CurrentSpawnedFact,
  'chatroomId' | 'reason' | 'harnessSessionId' | 'configuration'
> & {
  chatroomId: string;
  reason?: string | undefined;
  harnessSessionId?: string | undefined;
  configuration: LocalLaunchConfiguration;
};
/** Historical spawn rows have no configuration and keep an optional top-level model. */
type LocalLegacySpawn = Omit<
  LegacySpawnedFact,
  'chatroomId' | 'reason' | 'harnessSessionId' | 'model'
> & {
  chatroomId: string;
  reason?: string | undefined;
  harnessSessionId?: string | undefined;
  model?: string | undefined;
};

export type TaskReadReason = NonNullable<TaskReadFact['reason']>;
export type TaskReadExpectedStatus = TaskReadFact['expectedStatus'];

/**
 * CLI-produced task read intent: the backend wire shape with the table IDs
 * widened to plain strings before the outbox send brands them.
 */
export type TaskReadLifecycleFact = Omit<TaskReadFact, 'chatroomId' | 'taskId' | 'reason'> & {
  chatroomId: string;
  taskId: string;
  reason?: TaskReadReason | undefined;
};

export type AgentLifecycleFact =
  | {
      kind: 'activity';
      chatroomId: string;
      role: string;
      action: string;
      taskId?: string | undefined;
      revisionKey: string;
      emittedAt: number;
    }
  | LocalCurrentSpawn
  | {
      kind: 'exited';
      chatroomId: string;
      role: string;
      pid: number;
      stopReason?: string | undefined;
      stopSignal?: string | undefined;
      exitCode?: number | undefined;
      signal?: string | undefined;
      agentHarness?: string | undefined;
      revisionKey: string;
      emittedAt: number;
    }
  | TaskReadLifecycleFact
  | {
      kind: 'turn_failed';
      chatroomId: string;
      role: string;
      taskId?: string | undefined;
      harnessSessionId?: string | undefined;
      turnId: string;
      status: string;
      source: string;
      error?: string | undefined;
      revisionKey: string;
      emittedAt: number;
    }
  | {
      kind: 'status';
      chatroomId: string;
      role: string;
      status: 'offline' | 'starting' | 'waiting' | 'working' | 'stopping' | 'error';
      errorSource?: 'configuration' | 'runtime' | 'task' | 'stop' | undefined;
      errorCode?: string | undefined;
      errorMessage?: string | undefined;
      revisionKey: string;
      emittedAt: number;
    }
  | {
      kind: 'chatroom_shutdown_complete';
      chatroomId: string;
      commandId: string;
      finalizeChatroom?: boolean | undefined;
      /**
       * Protocol proof from a marked team-switch stop: every captured target was
       * verified absent before this fact was persisted. Only the marked executor
       * may set it.
       */
      stopProof?: 'verified-targets' | undefined;
      revisionKey: string;
      emittedAt: number;
    }
  | { kind: 'cleared_all_pids'; revisionKey: string; emittedAt: number };

/**
 * A lifecycle fact decoded from durable storage or received for sending: a
 * current producer fact or a legacy spawn row with a top-level model.
 */
export type DecodedAgentLifecycleFact = AgentLifecycleFact | LocalLegacySpawn;

/** Audit-log / retry payload for agent.exited — not valid as a lifecycle fact. */
export type AgentExitAuditArgs = {
  sessionId: string;
  machineId: string;
  chatroomId: string;
  role: string;
  pid: number;
  stopReason?: string | undefined;
  stopSignal?: string | undefined;
  exitCode?: number | undefined;
  signal?: string | undefined;
  agentHarness?: string | undefined;
};

export type ExitedLifecycleFact = Extract<AgentLifecycleFact, { kind: 'exited' }>;

export function buildExitedLifecycleFact(
  auditArgs: AgentExitAuditArgs,
  emittedAt: number
): ExitedLifecycleFact {
  const { sessionId: _sessionId, machineId: _machineId, ...fields } = auditArgs;
  return {
    kind: 'exited',
    ...fields,
    revisionKey: buildAgentLifecycleRevisionKey('exited', {
      chatroomId: auditArgs.chatroomId,
      role: auditArgs.role,
      pid: auditArgs.pid,
      emittedAt,
    }),
    emittedAt,
  };
}

/** Strip audit-only fields accidentally persisted on lifecycle facts (legacy outbox rows). */
// fallow-ignore-next-line complexity
export function normalizeAgentLifecycleFact(raw: unknown): DecodedAgentLifecycleFact {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid agent lifecycle fact');
  }
  const value = raw as Record<string, unknown>;
  const { sessionId: _sessionId, machineId: _machineId, ...rest } = value;
  return decodedAgentLifecycleFactSchema.parse(rest);
}

export function buildActivityLifecycleFact(params: {
  chatroomId: string;
  role: string;
  action: string;
  taskId?: string | undefined;
  emittedAt?: number | undefined;
}): Extract<AgentLifecycleFact, { kind: 'activity' }> {
  const emittedAt = params.emittedAt ?? Date.now();
  return {
    kind: 'activity',
    chatroomId: params.chatroomId,
    role: params.role,
    action: params.action,
    ...(params.taskId ? { taskId: params.taskId } : {}),
    revisionKey: buildAgentLifecycleRevisionKey('activity', { ...params, emittedAt }),
    emittedAt,
  };
}

export function buildTaskReadLifecycleFact(params: {
  chatroomId: string;
  role: string;
  taskId: string;
  expectedStatus: TaskReadExpectedStatus;
  expectedUpdatedAt: number;
  reason: TaskReadReason;
  emittedAt?: number;
}): TaskReadLifecycleFact {
  const emittedAt = params.emittedAt ?? Date.now();
  return {
    kind: 'task_read',
    chatroomId: params.chatroomId,
    role: params.role,
    taskId: params.taskId,
    expectedStatus: params.expectedStatus,
    expectedUpdatedAt: params.expectedUpdatedAt,
    reason: params.reason,
    revisionKey: buildAgentLifecycleRevisionKey('task_read', {
      chatroomId: params.chatroomId,
      role: params.role,
      taskId: params.taskId,
      expectedStatus: params.expectedStatus,
      expectedUpdatedAt: params.expectedUpdatedAt,
      reason: params.reason,
      emittedAt,
    }),
    emittedAt,
  };
}

export function buildAgentStatusFact(params: {
  chatroomId: string;
  role: string;
  status: Extract<AgentLifecycleFact, { kind: 'status' }>['status'];
  errorSource?: Extract<AgentLifecycleFact, { kind: 'status' }>['errorSource'];
  errorCode?: string;
  errorMessage?: string;
  emittedAt?: number;
}): Extract<AgentLifecycleFact, { kind: 'status' }> {
  const emittedAt = params.emittedAt ?? Date.now();
  return {
    kind: 'status',
    chatroomId: params.chatroomId,
    role: params.role,
    status: params.status,
    ...(params.errorSource ? { errorSource: params.errorSource } : {}),
    ...(params.errorCode ? { errorCode: params.errorCode } : {}),
    ...(params.errorMessage ? { errorMessage: params.errorMessage } : {}),
    revisionKey: buildAgentLifecycleRevisionKey('status', {
      chatroomId: params.chatroomId,
      role: params.role,
      status: params.status,
      errorCode: params.errorCode,
      emittedAt,
    }),
    emittedAt,
  };
}

export function agentLifecycleDeliveryKey(
  machineId: string,
  fact: DecodedAgentLifecycleFact
): string {
  if (fact.kind === 'cleared_all_pids') return `${machineId}:__machine__`;
  if (fact.kind === 'chatroom_shutdown_complete')
    return `${machineId}:${fact.chatroomId}:shutdown:${fact.commandId}`;
  return `${machineId}:${fact.chatroomId}:${fact.role.toLowerCase()}`;
}

export function buildAgentLifecycleRevisionKey(
  prefix: string,
  parts: Record<string, string | number | undefined>
): string {
  return `${prefix}:${Object.entries(parts)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${v}`)
    .join(':')}`;
}
