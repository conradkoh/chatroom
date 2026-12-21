// fallow-ignore-file code-duplication complexity
/**
 * Pure agent lifecycle fact types and builders.
 *
 * These are CLI-produced wire shapes with plain string IDs. The outbox adapter
 * brands the IDs at the Convex boundary and owns the decode schema.
 */

/** Launch intent admitted before a provider process starts. */
export type AgentLaunchConfiguration = {
  agentHarness: string;
  model?: string | undefined;
  workingDir: string;
  binding: {
    snapshotId: string;
    requestId: string;
    workspaceId: string | null;
  };
};

/**
 * Local optional fields keep the CLI's existing `| undefined` semantics: producers
 * and the decode boundary both pass explicit `undefined`.
 */
type LocalLaunchConfiguration = Omit<AgentLaunchConfiguration, 'model'> & {
  model?: string | undefined;
};

/** The produced current spawn carries the exact configuration that passed pre-spawn authorization. */
type LocalCurrentSpawn = {
  kind: 'spawned';
  chatroomId: string;
  role: string;
  pid: number;
  reason?: string | undefined;
  harnessSessionId?: string | undefined;
  configuration: LocalLaunchConfiguration;
  revisionKey: string;
  emittedAt: number;
};

/** Historical spawn rows have no configuration and keep an optional top-level model. */
type LocalLegacySpawn = {
  kind: 'spawned';
  chatroomId: string;
  role: string;
  pid: number;
  reason?: string | undefined;
  harnessSessionId?: string | undefined;
  model?: string | undefined;
  revisionKey: string;
  emittedAt: number;
};

export type TaskReadReason = 'turn_progress' | 'discrepancy';
export type TaskReadExpectedStatus = 'pending' | 'acknowledged';

/** CLI-produced task read intent with the table IDs as plain strings. */
export type TaskReadLifecycleFact = {
  kind: 'task_read';
  chatroomId: string;
  role: string;
  taskId: string;
  expectedStatus: TaskReadExpectedStatus;
  expectedUpdatedAt: number;
  reason?: TaskReadReason | undefined;
  revisionKey: string;
  emittedAt: number;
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
