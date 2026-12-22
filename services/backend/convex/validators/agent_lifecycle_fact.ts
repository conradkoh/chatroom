import { v, type Infer } from 'convex/values';

import { agentHarnessValidator } from '../../src/domain/entities/agent';

/**
 * Launch intent admitted before a provider process starts: the harness, an
 * optional model override and the normalized working directory. This is the
 * configuration the daemon sent to `machines.authorizeAgentStart`.
 */
export const launchIntentFields = {
  agentHarness: agentHarnessValidator,
  model: v.optional(v.string()),
  workingDir: v.string(),
};
const launchIntentValidator = v.object(launchIntentFields);
export { launchIntentValidator };

/**
 * Exact launch snapshot admitted by authorization. `snapshotId` identifies the
 * row and `requestId` identifies its version; `workspaceId` is null only for a
 * genuinely unscoped launch. The IDs are independent of the causal journal.
 */
export const launchBindingValidator = v.object({
  snapshotId: v.id('chatroom_agentLastSentLaunchRequests'),
  requestId: v.string(),
  workspaceId: v.union(v.id('chatroom_workspaces'), v.null()),
});

/** Full launch configuration: the admitted intent plus its exact binding. */
export const agentLaunchConfigurationValidator = v.object({
  ...launchIntentFields,
  binding: launchBindingValidator,
});

export type LaunchIntent = Readonly<Infer<typeof launchIntentValidator>>;
export type LaunchBinding = Readonly<Infer<typeof launchBindingValidator>>;
export type AgentLaunchConfiguration = Readonly<Infer<typeof agentLaunchConfigurationValidator>>;

/** Fields shared by the current and legacy spawned wire variants. */
const spawnedFields = {
  kind: v.literal('spawned'),
  chatroomId: v.id('chatroom_rooms'),
  role: v.string(),
  pid: v.number(),
  reason: v.optional(v.string()),
  harnessSessionId: v.optional(v.string()),
  revisionKey: v.string(),
  emittedAt: v.number(),
};

/**
 * Current-daemon spawn: carries the exact configuration that passed pre-spawn
 * authorization. It has no top-level model; a mixed payload fails validation.
 */
const currentSpawnedFact = v.object({
  ...spawnedFields,
  configuration: agentLaunchConfigurationValidator,
});

/** Compatibility shape for historical/outstanding facts written before 2B. */
const legacySpawnedFact = v.object({
  ...spawnedFields,
  model: v.optional(v.string()),
});

export type CurrentSpawnedFact = Readonly<Infer<typeof currentSpawnedFact>>;
export type LegacySpawnedFact = Readonly<Infer<typeof legacySpawnedFact>>;

const exitedFact = v.object({
  kind: v.literal('exited'),
  chatroomId: v.id('chatroom_rooms'),
  role: v.string(),
  pid: v.number(),
  stopReason: v.optional(v.string()),
  stopSignal: v.optional(v.string()),
  exitCode: v.optional(v.number()),
  signal: v.optional(v.string()),
  agentHarness: v.optional(v.string()),
  revisionKey: v.string(),
  emittedAt: v.number(),
});
const clearedAllPidsFact = v.object({
  kind: v.literal('cleared_all_pids'),
  revisionKey: v.string(),
  emittedAt: v.number(),
});
export const agentActivityFactValidator = v.object({
  kind: v.literal('activity'),
  chatroomId: v.id('chatroom_rooms'),
  role: v.string(),
  action: v.string(),
  taskId: v.optional(v.id('chatroom_tasks')),
  revisionKey: v.string(),
  emittedAt: v.number(),
});
const turnFailedFact = v.object({
  kind: v.literal('turn_failed'),
  chatroomId: v.id('chatroom_rooms'),
  role: v.string(),
  taskId: v.optional(v.id('chatroom_tasks')),
  harnessSessionId: v.optional(v.string()),
  turnId: v.string(),
  status: v.string(),
  source: v.string(),
  error: v.optional(v.string()),
  revisionKey: v.string(),
  emittedAt: v.number(),
});
const statusFact = v.object({
  kind: v.literal('status'),
  chatroomId: v.id('chatroom_rooms'),
  role: v.string(),
  status: v.union(
    v.literal('offline'),
    v.literal('starting'),
    v.literal('waiting'),
    v.literal('working'),
    v.literal('stopping'),
    v.literal('error')
  ),
  errorSource: v.optional(
    v.union(v.literal('configuration'), v.literal('runtime'), v.literal('task'), v.literal('stop'))
  ),
  errorCode: v.optional(v.string()),
  errorMessage: v.optional(v.string()),
  revisionKey: v.string(),
  emittedAt: v.number(),
});
/** One role and optional directory that a marked team-switch stop changed. */
const stoppedTargetValidator = v.object({
  role: v.string(),
  workingDir: v.optional(v.string()),
});
const chatroomShutdownCompleteFact = v.object({
  kind: v.literal('chatroom_shutdown_complete'),
  chatroomId: v.id('chatroom_rooms'),
  commandId: v.id('chatroom_machineCommandInbox'),
  finalizeChatroom: v.optional(v.boolean()),
  /**
   * `verified-targets` is a protocol assertion from the marked team-switch
   * executor: every captured target was verified absent before this fact was
   * persisted. Only a marked stop may present it.
   */
  stopProof: v.optional(v.literal('verified-targets')),
  /**
   * Exact scope the marked stop changed. The completion writes only these
   * targets. A legacy fact without it keeps the room-scoped completion path.
   */
  stoppedTargets: v.optional(v.array(stoppedTargetValidator)),
  revisionKey: v.string(),
  emittedAt: v.number(),
});
const taskReadFact = v.object({
  kind: v.literal('task_read'),
  chatroomId: v.id('chatroom_rooms'),
  role: v.string(),
  taskId: v.id('chatroom_tasks'),
  expectedStatus: v.union(v.literal('pending'), v.literal('acknowledged')),
  expectedUpdatedAt: v.number(),
  reason: v.optional(v.union(v.literal('turn_progress'), v.literal('discrepancy'))),
  revisionKey: v.string(),
  emittedAt: v.number(),
});

export type TaskReadFact = Readonly<Infer<typeof taskReadFact>>;
export type StoppedTargetFact = Readonly<Infer<typeof stoppedTargetValidator>>;

/**
 * Causal position of a daemon lifecycle fact in its durable SQLite outbox.
 * The endpoint validates a positive safe-integer sequence; the journal id is
 * opaque and compared only for equality.
 */
export const outboxOrderValidator = v.object({
  journalId: v.string(),
  sequence: v.number(),
});

export const agentLifecycleFactValidator = v.union(
  currentSpawnedFact,
  legacySpawnedFact,
  exitedFact,
  clearedAllPidsFact,
  agentActivityFactValidator,
  turnFailedFact,
  statusFact,
  chatroomShutdownCompleteFact,
  taskReadFact
);
