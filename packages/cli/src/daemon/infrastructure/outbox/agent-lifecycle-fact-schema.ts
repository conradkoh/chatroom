import { AGENT_HARNESSES } from '@workspace/backend/src/domain/entities/agent.js';
import { z } from 'zod';

import type { Id } from '../../../api.js';
import type {
  AgentLifecycleFact,
  DecodedAgentLifecycleFact,
} from '../../domain/entities/agent-lifecycle-fact.js';

const revision = { revisionKey: z.string(), emittedAt: z.number() };
const agent = { ...revision, chatroomId: z.string(), role: z.string() };

const spawned = {
  ...agent,
  kind: z.literal('spawned'),
  pid: z.number(),
  reason: z.string().optional(),
  harnessSessionId: z.string().optional(),
};

/**
 * Current-daemon spawn: the exact configuration admitted by pre-spawn
 * authorization. Branding happens only for the SQLite-parsed nested IDs; the
 * runtime table identity is validated by Convex.
 */
const currentSpawn = z.strictObject({
  ...spawned,
  configuration: z.strictObject({
    agentHarness: z.enum(AGENT_HARNESSES),
    model: z.string().optional(),
    workingDir: z.string(),
    binding: z.strictObject({
      snapshotId: z.string().transform((id) => id as Id<'chatroom_agentLastSentLaunchRequests'>),
      requestId: z.string(),
      workspaceId: z
        .string()
        .transform((id) => id as Id<'chatroom_workspaces'>)
        .nullable(),
    }),
  }),
});

/** Compatibility shape for historical/outstanding rows written before 2B. */
const legacySpawn = z.strictObject({ ...spawned, model: z.string().optional() });

/** Wire shape shared by new writes and recovery; Convex validates table IDs. */
export const agentLifecycleFactSchema = z.discriminatedUnion('kind', [
  currentSpawn,
  z.strictObject({
    ...agent,
    kind: z.literal('exited'),
    pid: z.number(),
    stopReason: z.string().optional(),
    stopSignal: z.string().optional(),
    exitCode: z.number().optional(),
    signal: z.string().optional(),
    agentHarness: z.string().optional(),
  }),
  z.strictObject({
    ...agent,
    kind: z.literal('activity'),
    action: z.string(),
    taskId: z.string().optional(),
  }),
  z.strictObject({
    ...agent,
    kind: z.literal('task_read'),
    taskId: z.string(),
    expectedStatus: z.enum(['pending', 'acknowledged']),
    expectedUpdatedAt: z.number(),
    reason: z.enum(['turn_progress', 'discrepancy']).optional(),
  }),
  z.strictObject({
    ...agent,
    kind: z.literal('turn_failed'),
    taskId: z.string().optional(),
    harnessSessionId: z.string().optional(),
    turnId: z.string(),
    status: z.string(),
    source: z.string(),
    error: z.string().optional(),
  }),
  z.strictObject({
    ...agent,
    kind: z.literal('status'),
    status: z.enum(['offline', 'starting', 'waiting', 'working', 'stopping', 'error']),
    errorSource: z.enum(['configuration', 'runtime', 'task', 'stop']).optional(),
    errorCode: z.string().optional(),
    errorMessage: z.string().optional(),
  }),
  z.strictObject({
    ...revision,
    kind: z.literal('chatroom_shutdown_complete'),
    chatroomId: z.string(),
    commandId: z.string(),
    finalizeChatroom: z.boolean().optional(),
    stopProof: z.literal('verified-targets').optional(),
    stoppedTargets: z
      .array(z.strictObject({ role: z.string(), workingDir: z.string().optional() }))
      .optional(),
  }),
  z.strictObject({ ...revision, kind: z.literal('cleared_all_pids') }),
]) satisfies z.ZodType<AgentLifecycleFact>;

/**
 * Read boundary for persisted outbox rows. A same-key historical legacy spawn
 * may precede a current row, so delivery decodes either wire form; a malformed
 * row matches neither variant and is quarantined.
 */
export const decodedAgentLifecycleFactSchema = z.union([
  agentLifecycleFactSchema,
  legacySpawn,
]) satisfies z.ZodType<DecodedAgentLifecycleFact>;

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
