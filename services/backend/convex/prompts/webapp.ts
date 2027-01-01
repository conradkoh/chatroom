/** Convex queries for serving agent prompts to the CLI. */

import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { generateAgentPrompt } from '../../prompts/base/webapp/init/generator';
import { composeRoleGuidance } from '../../prompts/role-guidance';
import { getChatroomIdLine } from '../../prompts/sections/chatroom-id-line';
import { WRITING_STANDARD } from '../../prompts/sections/writing-standard';
import { normalizeChatroomType } from '../../src/domain/entities/chatroom';
import { DEVELOPMENT_WORKFLOW_CUSTOMIZATION_TYPE } from '../../src/domain/types/skills';
import { getAgentConfig } from '../../src/domain/usecase/agent/get-agent-config';
import type { Id } from '../_generated/dataModel';
import { query } from '../_generated/server';
import { requireChatroomAccess } from '../auth/chatroomAccess';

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
    // The prompt carries this room's skill customization, so the caller must own the room.
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, chatroomId);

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
      chatroomType: normalizeChatroomType(chatroom.type),
    });

    if (customization && customization.isEnabled) {
      // Saved workflow text replaces the base prompt; the writing standard and the
      // chatroom id line are each appended once.
      const parts = [customization.content];
      if (!customization.content.includes(WRITING_STANDARD)) parts.push(WRITING_STANDARD);
      const chatroomIdLine = getChatroomIdLine(args.chatroomId);
      if (!customization.content.includes(chatroomIdLine)) parts.push(chatroomIdLine);
      return parts.join('\n\n');
    }

    return basePrompt;
  },
});

/** Returns role-specific operating-model guidance (used by get-role-guidance CLI). */
export const getRoleGuidance = query({
  args: rolePromptQueryArgs,
  handler: async (ctx, args) => {
    const chatroomId = args.chatroomId as Id<'chatroom_rooms'>;
    await requireChatroomAccess(ctx, args.sessionId, chatroomId);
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
      agentType: agentConfigResult.found
        ? (agentConfigResult.config.type as 'remote' | 'custom' | 'unset')
        : 'unset',
      agentHarness: agentConfigResult.found ? agentConfigResult.config.agentHarness : undefined,
    });
  },
});
