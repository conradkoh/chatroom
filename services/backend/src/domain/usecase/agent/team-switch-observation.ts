/**
 * Read-only team-switch barrier and causal-order gates.
 *
 * Kept separate from `team-switch-stop.ts` so the projection read model can use
 * it without importing the completion/reconciliation path (which imports the
 * read model).
 *
 * Two clocks describe one daemon fact:
 * - `emittedAt` is the daemon wall clock. It never decreases, but it can roll
 *   backwards relative to an earlier fact, so it cannot prove causal order.
 * - `outboxOrder` is the durable SQLite row position. Within one journal a
 *   strictly greater sequence is causally newer.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { getActiveTeamStructure } from '../team/active-team-structure';

type DbCtx = MutationCtx | QueryCtx;

/** Causal position of one lifecycle fact in its durable daemon outbox. */
export type LifecycleOutboxOrder = { journalId: string; sequence: number };

/** Positive safe-integer sequence and non-empty opaque journal id. */
// fallow-ignore-next-line complexity
export function isValidOutboxOrder(value: unknown): value is LifecycleOutboxOrder {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { journalId?: unknown; sequence?: unknown };
  return (
    typeof candidate.journalId === 'string' &&
    candidate.journalId.length > 0 &&
    typeof candidate.sequence === 'number' &&
    Number.isSafeInteger(candidate.sequence) &&
    candidate.sequence > 0
  );
}

/**
 * Compare a fact position against a recorded one. Positions in different
 * journals are incomparable: only a verified stop may replace the journal.
 */
export function compareOutboxOrder(
  incoming: LifecycleOutboxOrder,
  recorded: LifecycleOutboxOrder
): 'newer' | 'stale' | 'incomparable' {
  if (incoming.journalId !== recorded.journalId) return 'incomparable';
  return incoming.sequence > recorded.sequence ? 'newer' : 'stale';
}

export async function findTeamSwitchStop(
  ctx: DbCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; machineId?: string | undefined }
): Promise<Doc<'chatroom_machineCommandInbox'> | null> {
  const machineId = args.machineId;
  if (machineId !== undefined) {
    return (
      (await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_team_switch_chatroom_machine', (q) =>
          q.eq('teamSwitchChatroomId', args.chatroomId).eq('machineId', machineId)
        )
        .first()) ?? null
    );
  }
  return (
    (await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_team_switch_chatroom_machine', (q) =>
        q.eq('teamSwitchChatroomId', args.chatroomId)
      )
      .first()) ?? null
  );
}

/**
 * The machine's acknowledged machine action stream position. Zero before the
 * daemon acknowledges any entry, so an unacknowledged command cannot complete a
 * marked stop.
 */
export async function readAcknowledgedActionSeq(ctx: DbCtx, machineId: string): Promise<number> {
  const head = await ctx.db
    .query('chatroom_machineActionSeqHeads')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
  return head?.acknowledgedSeq ?? 0;
}

/**
 * True when a daemon observation must be discarded: a marked stop is
 * outstanding for that machine, or the observation is causally at/below the
 * machine's room-local floor.
 *
 * With a stamped floor the journal must match and the sequence must be strictly
 * greater. Without one, the legacy wall-clock floor applies. A different-journal
 * ordinary observation can never select a new journal.
 */
// fallow-ignore-next-line complexity
export async function shouldDropTeamSwitchObservation(
  ctx: DbCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    machineId: string;
    emittedAt?: number | undefined;
    order?: LifecycleOutboxOrder | undefined;
  }
): Promise<boolean> {
  const barrier = await findTeamSwitchStop(ctx, {
    chatroomId: args.chatroomId,
    machineId: args.machineId,
  });
  if (barrier) return true;
  const active = await getActiveTeamStructure(ctx, args.chatroomId);
  const floor = active?.teamStopWatermarks?.find((mark) => mark.machineId === args.machineId);
  if (!floor) return false;

  const floorOrder = floor.outboxOrder;
  if (floorOrder) {
    // A stamped floor requires a causal position in the same journal.
    if (!args.order) return true;
    return compareOutboxOrder(args.order, floorOrder) !== 'newer';
  }

  // Legacy floor: timestamp comparison (the floor carries no journal to compare).
  if (args.emittedAt === undefined) return false;
  return args.emittedAt <= floor.emittedAt;
}
