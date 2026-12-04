/** Convex queries for serving agent prompts to the CLI. */

import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { generateAgentPrompt } from '../../prompts/base/webapp/init/generator';
import type { CommandSurface } from '../../prompts/cli/command-surface';
import { composeRoleGuidance } from '../../prompts/role-guidance';
import { WRITING_STANDARD } from '../../prompts/sections/writing-standard';
import { resolveCommandSurface } from '../../src/domain/entities/breakout-room';
import { DEVELOPMENT_WORKFLOW_CUSTOMIZATION_TYPE } from '../../src/domain/types/skills';
import { getAgentConfig } from '../../src/domain/usecase/agent/get-agent-config';
import type { Id } from '../_generated/dataModel';
import { query } from '../_generated/server';
import { requireChatroomAccess } from '../auth/chatroomAccess';

/** The surface a webapp render targets: the chatroom's own surface, or main when the room is unknown. */
function resolveWebappCommandSurface(
  chatroom: { breakoutParentId?: unknown } | null
): CommandSurface {
  return chatroom ? resolveCommandSurface(chatroom) : 'main';
}

const rolePromptQueryArgs = {
  ...SessionIdArg,
  chatroomId: v.string(),
  role: v.string(),
  teamId: v.optional(v.string()),
  teamName: v.string(),
  teamRoles: v.array(v.string()),
  teamEntryPoint: v.optional(v.string()),
  convexUrl: v.optional(v.string()),
};

/** Returns the full agent initialization prompt for a role (used by the CLI get-system-prompt command). */
export const getAgentPrompt = query({
  args: rolePromptQueryArgs,
  handler: async (ctx, args) => {
    const chatroomId = args.chatroomId as Id<'chatroom_rooms'>;
    // The prompt carries this room's skill customization, so the caller must act in the room.
    // `shared` accepts an ordinary CLI/web session and the room's own breakout session; every
    // other room is refused. The CLI resolves the room with `chatrooms.get` first.
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, chatroomId, 'shared');

    // Check for a skill customization for this chatroom
    const customization = await ctx.db
      .query('chatroom_skillCustomizations')
      .withIndex('by_chatroomId_type', (q) =>
        q.eq('chatroomId', chatroomId).eq('type', DEVELOPMENT_WORKFLOW_CUSTOMIZATION_TYPE)
      )
      .first();

    const basePrompt = generateAgentPrompt({
      chatroomId: args.chatroomId,
      role: args.role,
      teamId: args.teamId,
      teamName: args.teamName,
      teamRoles: args.teamRoles,
      teamEntryPoint: args.teamEntryPoint,
      convexUrl: args.convexUrl,
      commandSurface: resolveWebappCommandSurface(chatroom),
    });

    if (customization && customization.isEnabled) {
      // Saved workflow text replaces the base prompt; the shared writing standard is appended once.
      return customization.content.includes(WRITING_STANDARD)
        ? customization.content
        : `${customization.content}\n\n${WRITING_STANDARD}`;
    }

    return basePrompt;
  },
});

/** Returns role-specific operating-model guidance (used by get-role-guidance CLI). */
export const getRoleGuidance = query({
  args: rolePromptQueryArgs,
  handler: async (ctx, args) => {
    const chatroomId = args.chatroomId as Id<'chatroom_rooms'>;
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, chatroomId, 'shared');
    const agentConfigResult = await getAgentConfig(ctx, {
      chatroomId,
      role: args.role,
    });

    return composeRoleGuidance({
      chatroomId: args.chatroomId,
      role: args.role,
      teamId: args.teamId,
      teamName: args.teamName,
      teamRoles: args.teamRoles,
      teamEntryPoint: args.teamEntryPoint,
      convexUrl: args.convexUrl ?? '',
      commandSurface: resolveWebappCommandSurface(chatroom),
      agentType: agentConfigResult.found
        ? (agentConfigResult.config.type as 'remote' | 'custom' | 'unset')
        : 'unset',
      agentHarness: agentConfigResult.found ? agentConfigResult.config.agentHarness : undefined,
    });
  },
});
