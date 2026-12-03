import { resolveActiveTeam } from '../../src/domain/usecase/team/active-team-structure';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';

type DbCtx = QueryCtx | MutationCtx;

export type ResolvedChatroom = Doc<'chatroom_rooms'> & {
  teamId?: string;
  teamName?: string;
  teamRoles?: string[];
  teamEntryPoint?: string;
};

/**
 * Resolves the active immutable team definition into the legacy-shaped view
 * expected by older domain helpers. The assignment table remains the only
 * source used to populate these fields; callers must not persist them.
 */
export async function withActiveTeamStructure(
  ctx: DbCtx,
  chatroom: Doc<'chatroom_rooms'>
): Promise<ResolvedChatroom> {
  const resolved = await resolveActiveTeam(ctx, chatroom._id);
  if (!resolved) return chatroom;
  const structure = resolved.structure;
  // A custom/imported structure without persisted roles keeps whatever the room
  // already carries rather than replacing it with an empty role list.
  if (structure.roles.length === 0 && chatroom.teamRoles !== undefined) return chatroom;
  return {
    ...chatroom,
    teamId: structure.teamId,
    teamName: structure.teamName,
    teamRoles: structure.roles.map(({ role }) => role),
    teamEntryPoint: structure.entryPoint,
  };
}
