import { assertAgentHarnessAvailable } from './assert-agent-harness-available';
import { recordLastSentLaunchRequest } from './record-last-sent-launch-request';
import type { AgentConfigTarget } from './resolve-agent-config-target';
import { normalizeWorkingDir } from './workspace-match';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { validateWorkingDir } from '../../../../convex/workspacePathSecurity';
import type { AgentHarness } from '../../entities/agent';
import { getActiveTeamMemberRoles, getActiveTeamStructure } from '../team/active-team-structure';

export interface SaveAgentConfigInput {
  chatroomId: Id<'chatroom_rooms'>;
  workspaceId: Id<'chatroom_workspaces'>;
  role: string;
  machineId: string;
  agentHarness: AgentHarness;
  model: string;
  workingDir: string;
  requestedBy: Id<'users'>;
  /**
   * A pre-resolved target from a reviewed plan (same mutation). The explicit save path keeps
   * resolving the active assignment itself.
   */
  target?: AgentConfigTarget | undefined;
}

/**
 * Persists an agent configuration as the latest sent launch request. Starts no agent.
 *
 * The caller owns session authentication (`requireChatroomAccess` / `requireMachineOwner`): this
 * use case takes no session. Checks run in the same order as the web mutation always did, and the
 * stored `model` is untrimmed — only the emptiness check trims.
 */
export async function saveAgentConfig(
  ctx: MutationCtx,
  a: SaveAgentConfigInput
): Promise<Doc<'chatroom_agentLastSentLaunchRequests'>> {
  assertConfigInput(a);
  await requireWorkspaceForConfig(ctx, a);
  await assertHarnessAvailable(ctx, a);
  const activeStructure = await requireTeamStructure(ctx, a.chatroomId);
  if (a.target) await assertReviewedTargetMatches(ctx, a, activeStructure.teamStructureId);

  const requestId = crypto.randomUUID();
  return recordLastSentLaunchRequest(ctx, {
    requestId,
    commandId: `configuration:${requestId}`,
    chatroomId: a.chatroomId,
    teamStructureId: activeStructure.teamStructureId,
    role: a.role,
    agentType: 'remote',
    machineId: a.machineId,
    workspaceId: a.workspaceId,
    agentHarness: a.agentHarness,
    model: a.model, // untrimmed, as today
    workingDir: a.workingDir,
    reason: 'user.config',
    wantResume: false,
    requestedBy: a.requestedBy,
    requestedAt: Date.now(),
  });
}

/**
 * A reviewed plan may only save a role that is still a member of the active
 * team, for the same room/structure/workspace/machine it was resolved against.
 */
// fallow-ignore-next-line complexity
async function assertReviewedTargetMatches(
  ctx: MutationCtx,
  a: SaveAgentConfigInput,
  teamStructureId: string
): Promise<void> {
  const target = a.target;
  if (!target) return;
  // Membership uses the same room-persisted-role resolution as the plan that
  // produced this target, so a custom/imported team stays controllable.
  const members = await getActiveTeamMemberRoles(ctx, a.chatroomId);
  const member = members === null || members.has(a.role.trim().toLowerCase());
  if (!member) throw new Error(`Role "${a.role}" is not part of the active team`);
  if (
    target.chatroomId !== a.chatroomId ||
    target.teamStructureId !== teamStructureId ||
    target.workspace._id !== a.workspaceId ||
    target.role.trim().toLowerCase() !== a.role.trim().toLowerCase()
  ) {
    throw new Error('Reviewed configuration target no longer matches the active team or workspace');
  }
}

/** The two input checks, in the order the web mutation has always run them. */
function assertConfigInput(a: SaveAgentConfigInput): void {
  validateWorkingDir(a.workingDir);
  if (!a.model.trim()) throw new Error('Agent model is required');
}

/** The configured workspace must be the same live workspace on the same machine. */
async function requireWorkspaceForConfig(ctx: MutationCtx, a: SaveAgentConfigInput): Promise<void> {
  const workspace = await ctx.db.get('chatroom_workspaces', a.workspaceId);
  if (!workspace || !isWorkspaceForConfig(workspace, a)) {
    throw new Error('Workspace does not belong to this agent configuration');
  }
}

/** The room's active team structure, required for the launch request. */
async function requireTeamStructure(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_activeTeamStructures'>> {
  const activeStructure = await getActiveTeamStructure(ctx, chatroomId);
  if (!activeStructure) throw new Error(`Chatroom ${chatroomId} has no team structure`);
  return activeStructure;
}

/** A config may only point at a live workspace of the same room, machine and directory. */
function isWorkspaceForConfig(
  workspace: Doc<'chatroom_workspaces'>,
  a: SaveAgentConfigInput
): boolean {
  return (
    workspace.chatroomId === a.chatroomId &&
    workspace.removedAt === undefined &&
    workspace.machineId === a.machineId &&
    normalizeWorkingDir(workspace.workingDir) === normalizeWorkingDir(a.workingDir)
  );
}

/** The machine must exist and the target must offer the requested harness. */
async function assertHarnessAvailable(ctx: MutationCtx, a: SaveAgentConfigInput): Promise<void> {
  const machine = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', a.machineId))
    .first();
  if (!machine) throw new Error('Machine not found');

  await assertAgentHarnessAvailable(ctx, {
    chatroomId: a.chatroomId,
    machineId: a.machineId,
    harness: a.agentHarness,
  });
}
