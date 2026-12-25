/**
 * Machine action stream entities shared by the daemon stream consumer and the
 * services it feeds.
 *
 * The backend allocates one monotonic `seq` per machine across every stream
 * kind. A single durable cursor binds the daemon to one stream incarnation and
 * tracks the last accepted position. The cursor advances only after the entry
 * is durably accepted or applied; acknowledgement to Convex is separate and
 * may retry.
 *
 * `TaskChangeOrigin` mirrors the backend wire values. `role_placement` marks a
 * task change emitted when a role placement is created or moves machines.
 */

import type { AssignedTask } from './assigned-task.js';
import type {
  AgentStreamCommandPayload,
  ClaimedCommandPayload,
} from './claimed-machine-command.js';

/** Per-machine monotonic action stream position. */
export type MachineActionSeq = number;

/** Fields every configuration event shapes local state with. */
export interface AgentConfigEventFields {
  readonly _creationTime: number;
  readonly machineId: string;
  readonly chatroomId: string;
  readonly role: string;
  readonly agentType: string;
  readonly agentHarness: string;
  readonly model: string;
  readonly workingDir: string;
}

/**
 * One configuration event on the machine action stream. `seq` is the shared
 * per-machine position; the field set is what the configuration policy reads.
 */
export interface AgentConfigStreamEvent extends AgentConfigEventFields {
  readonly eventId: string;
  readonly seq: MachineActionSeq;
}

/** One configuration entry on the machine action stream. */
export interface AgentConfigStreamEntry {
  readonly seq: MachineActionSeq;
  readonly kind: 'agent_config';
  readonly event: AgentConfigStreamEvent;
}

/** One stop command payload on the machine action stream. */
export type AgentStopStreamCommand = Extract<ClaimedCommandPayload, { type: 'agent.stop' }>;

/** Command payload delivered on the machine action stream: start, restart, stop, or task completion. */
export type AgentCommandStreamCommand = AgentStreamCommandPayload | AgentStopStreamCommand;

/** One start, restart, task-completion, or stop command on the machine action stream. */
export interface AgentCommandStreamEntry {
  readonly seq: MachineActionSeq;
  readonly kind: 'agent_command';
  readonly commandId: string;
  /** Delivery deadline inherited from the inbox row. */
  readonly deadline: number;
  /** Row creation time, the command's original timestamp. */
  readonly timestamp: number;
  readonly command: AgentCommandStreamCommand;
  /** Present on a durable, room-wide team-switch stop barrier. */
  readonly teamSwitchChatroomId?: string | undefined;
}

/** Which write path emitted a task change; the daemon ignores its own projection echo. */
export const TASK_CHANGE_ORIGINS = [
  'ingress',
  'legacy_transition',
  'daemon_projection',
  'role_placement',
] as const;

export type TaskChangeOrigin = (typeof TASK_CHANGE_ORIGINS)[number];

/** Shared fields of one task ingress or transitional task change. */
interface TaskChangeStreamEntryBase {
  readonly seq: MachineActionSeq;
  readonly kind: 'task_change';
  readonly chatroomId: string;
  readonly taskId: string;
  /** Placement role of the machine that mirrors the task. */
  readonly role: string;
  readonly origin: TaskChangeOrigin;
}

/** A task change upserts the row or removes it locally. */
export type TaskChangeStreamEntry =
  | (TaskChangeStreamEntryBase & {
      readonly op: 'upsert';
      /** The routable active task row. */
      readonly task: AssignedTask;
    })
  | (TaskChangeStreamEntryBase & {
      readonly op: 'delete';
      /** A delete carries no task row. */
      readonly task: null;
    });

/** One entry on the machine action stream. */
export type MachineActionStreamEntry =
  AgentConfigStreamEntry | AgentCommandStreamEntry | TaskChangeStreamEntry;

/** Minimal shape the stream consumer orders any entry kind by. */
export interface MachineActionStreamEntryLike {
  readonly seq: MachineActionSeq;
  readonly kind: string;
}

/** Stream head: the stream identity, the last allocated position, and the last acknowledged one. */
export interface MachineActionStreamHead {
  /** Opaque stream incarnation identity: the head row `_id`, or null when no head row exists. */
  readonly streamId: string | null;
  readonly seq: MachineActionSeq;
  readonly acknowledgedSeq: MachineActionSeq;
}

/** One page of stream entries after the cursor, bound to one stream incarnation. */
export interface MachineActionStreamPage<TEntry extends MachineActionStreamEntryLike> {
  readonly streamId: string | null;
  readonly entries: readonly TEntry[];
  readonly hasMore: boolean;
}

/** Result of acknowledging a cursor: the current stream identity and acknowledged position. */
export interface MachineActionStreamAck {
  readonly streamId: string | null;
  readonly acknowledgedSeq: MachineActionSeq;
}

/** Durable cursor in `inboxes.sqlite`: the bound stream identity and the last applied position. */
export interface MachineSyncCursor {
  readonly streamId: string | null;
  readonly appliedSeq: MachineActionSeq;
}

/** Cursor and last known head from which the daemon derives slot state. */
export interface MachineSyncPosition {
  readonly appliedSeq: MachineActionSeq;
  /** Undefined until the stream head is observed. */
  readonly headSeq: MachineActionSeq | undefined;
}

function validateCursorStreamId(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0);
}

function validateCursorAppliedSeq(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * Validates a cursor record loaded from durable storage.
 *
 * A missing or unbound stream identity is invalid here: the consumer must
 * rebind to the observed stream incarnation and replay from zero. Returns null
 * for malformed input so the caller can log and reset instead of trusting it.
 */
// fallow-ignore-next-line complexity
export function parseMachineSyncCursor(value: unknown): MachineSyncCursor | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as { streamId?: unknown; appliedSeq?: unknown };
  if (!validateCursorStreamId(raw.streamId) || !validateCursorAppliedSeq(raw.appliedSeq)) {
    return null;
  }
  return { streamId: raw.streamId, appliedSeq: raw.appliedSeq };
}
