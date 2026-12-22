import { normalizeWorkingDir } from './workspace-match';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { WorkspaceAgentConfigInboxStatus } from '../../entities/chatroom-workspace-agent-config-inbox';
import { bumpMachineActionSeqHead } from '../machine/bump-machine-action-seq-head';

export interface WorkspaceAgentConfigInboxInput {
  machineId: string;
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  agentHarness: string;
  model: string;
  workingDir: string;
}

/**
 * Exact slot identity: machine + room + normalized role + normalized directory.
 * Two directories on one machine keep independent last-published configs, so a
 * single role-only key would treat a sibling's newer event as this slot's.
 */
function configInboxSlotKey(input: WorkspaceAgentConfigInboxInput): string {
  return [
    input.machineId,
    input.chatroomId,
    input.role.trim().toLowerCase(),
    normalizeWorkingDir(input.workingDir),
  ].join('|');
}

/**
 * Writes an agent config event to the machine's agent config inbox.
 *
 * Each write appends an immutable pending event with the next per-machine
 * `seq`. Processed events remain as history, and the daemon applies config in
 * `seq` order so a superseding event always wins.
 */
async function writeWorkspaceAgentConfigInboxEvent(
  ctx: MutationCtx,
  input: WorkspaceAgentConfigInboxInput
): Promise<void> {
  const role = input.role.trim().toLowerCase();
  const seq = await bumpMachineActionSeqHead(ctx, input.machineId);
  const fields = {
    machineId: input.machineId,
    chatroomId: input.chatroomId,
    role,
    agentType: 'remote' as const,
    agentHarness: input.agentHarness,
    model: input.model,
    workingDir: input.workingDir,
    slotKey: configInboxSlotKey(input),
    seq,
    status: WorkspaceAgentConfigInboxStatus.Pending,
    createdAt: Date.now(),
  };

  // Config events are immutable. Patching a pending row allows a delayed
  // acknowledgement for revision A to acknowledge revision B without the
  // daemon ever applying B.
  await ctx.db.insert('chatroomWorkspaceAgentConfigInbox', fields);
}

/** Bounded legacy history scan; used only when no slot-keyed event exists. */
const LATEST_EVENT_SCAN_LIMIT = 128;

/**
 * Publishes a config event only when the machine's latest event for this
 * workspace slot (room + role + normalized directory) is missing or carries a
 * different effective configuration (exact harness, trimmed model).
 *
 * Identity is the workspace slot, not the role: two directories on one
 * machine each keep their own last-published configuration, so starting
 * either one cannot make the sibling look stale and append a redundant event.
 *
 * The exact `slotKey` lookup is independent of how many sibling edits exist.
 * Rows written before the key was introduced are still found by a bounded
 * legacy role scan, so an older event keeps its no-write behaviour.
 *
 * A favourite save already published the event, so starting from that saved
 * snapshot produces neither a config write nor a redundant event.
 */
export async function ensureWorkspaceAgentConfigInboxEvent(
  ctx: MutationCtx,
  input: WorkspaceAgentConfigInboxInput
): Promise<void> {
  const latest =
    (await ctx.db
      .query('chatroomWorkspaceAgentConfigInbox')
      .withIndex('by_slotKey', (q) => q.eq('slotKey', configInboxSlotKey(input)))
      .order('desc')
      .first()) ?? (await findLegacyLatestEvent(ctx, input));

  if (latest && isSameEffectiveConfig(latest, input)) return;
  await writeWorkspaceAgentConfigInboxEvent(ctx, input);
}

/**
 * Compatibility read for events that predate `slotKey`. Bounded by the legacy
 * scan limit and only consulted when the exact keyed lookup misses.
 */
async function findLegacyLatestEvent(
  ctx: MutationCtx,
  input: WorkspaceAgentConfigInboxInput
): Promise<Doc<'chatroomWorkspaceAgentConfigInbox'> | null> {
  const role = input.role.trim().toLowerCase();
  const recent = await ctx.db
    .query('chatroomWorkspaceAgentConfigInbox')
    .withIndex('by_machine_chatroom_role', (q) =>
      q.eq('machineId', input.machineId).eq('chatroomId', input.chatroomId).eq('role', role)
    )
    .order('desc')
    .take(LATEST_EVENT_SCAN_LIMIT);
  return (
    recent.find(
      (event) => event.slotKey === undefined && isSameSlot(event.workingDir, input.workingDir)
    ) ?? null
  );
}

function isSameSlot(a: string, b: string): boolean {
  try {
    return normalizeWorkingDir(a) === normalizeWorkingDir(b);
  } catch {
    return false;
  }
}

function isSameEffectiveConfig(
  latest: { agentHarness: string; model: string; workingDir: string },
  input: WorkspaceAgentConfigInboxInput
): boolean {
  return (
    latest.agentHarness === input.agentHarness &&
    latest.model.trim() === input.model.trim() &&
    normalizeWorkingDir(latest.workingDir) === normalizeWorkingDir(input.workingDir)
  );
}
