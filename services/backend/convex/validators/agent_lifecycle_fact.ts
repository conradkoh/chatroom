import { v } from 'convex/values';

const spawnedFact = v.object({
  kind: v.literal('spawned'),
  chatroomId: v.id('chatroom_rooms'),
  role: v.string(),
  pid: v.number(),
  model: v.optional(v.string()),
  reason: v.optional(v.string()),
  harnessSessionId: v.optional(v.string()),
  revisionKey: v.string(),
  emittedAt: v.number(),
});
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
  revisionKey: v.string(),
  emittedAt: v.number(),
});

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
  spawnedFact,
  exitedFact,
  clearedAllPidsFact,
  agentActivityFactValidator,
  turnFailedFact,
  statusFact,
  chatroomShutdownCompleteFact
);
