/**
 * Machine action stream contracts shared by the daemon stream consumer and the
 * services it feeds.
 *
 * Every kind shares one per-machine monotonic `seq`, so one durable cursor
 * orders all kinds. The consumer applies entries strictly in `seq` order, and
 * a gap waits.
 */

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

/** One entry on the machine action stream. */
export type MachineActionStreamEntry = AgentConfigStreamEntry;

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
