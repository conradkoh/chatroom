/**
 * Live head branch facts of a chatroom's own primary workspace.
 *
 * One rule for a main chatroom and an ephemeral child. Reads the primary
 * workspace and its `head` git unit row only, so sibling git-unit churn does
 * not invalidate the listing reads that call this.
 *
 * Returns undefined when the chatroom has no active workspace, the head row is
 * missing or not available, or the branch is blank. A raw `'HEAD'` stays
 * `'HEAD'`; formatting happens on the display surface. `rememberedBranch` and
 * `defaultBranch` are omitted when absent or blank.
 */
import { getPrimaryWorkspaceForChatroom } from './get-primary-workspace-for-chatroom';
import { findUnitRow } from './workspace-git-unit-rows';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';

export interface PrimaryWorkspaceBranch {
  branch: string;
  rememberedBranch?: string;
  defaultBranch?: string;
}

// The guard chain is the rule itself: one primary workspace, one available head row.
// fallow-ignore-next-line complexity
export async function readPrimaryWorkspaceBranch(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<PrimaryWorkspaceBranch | undefined> {
  const workspace = await getPrimaryWorkspaceForChatroom(ctx, chatroomId);
  if (workspace === null) return undefined;
  const head = await findUnitRow(ctx, 'head', {
    machineId: workspace.machineId,
    workingDir: workspace.workingDir,
  });
  if (head === null || head.status !== 'available') return undefined;
  const branch = head.branch?.trim();
  if (!branch) return undefined;
  const rememberedBranch = head.rememberedBranch?.trim();
  const defaultBranch = head.defaultBranch?.trim();
  return {
    branch,
    ...(rememberedBranch ? { rememberedBranch } : {}),
    ...(defaultBranch ? { defaultBranch } : {}),
  };
}
