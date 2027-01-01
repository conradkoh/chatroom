/**
 * Agent Prompt Generator (Webapp / Custom Agent Version)
 *
 * Generates the full agent system prompt for custom agents (those set up by
 * copy-pasting the init prompt from the webapp). Delegates to composeSystemPrompt()
 * with agentType: 'custom' to ensure custom agents receive the same complete
 * prompt as remote agents.
 *
 * Used by:
 *   - Convex query api.prompts.webapp.getAgentPrompt (CLI get-system-prompt command)
 *   - PromptsContext (webapp frontend — pre-generates prompts for copy-paste UI)
 */

import type { ChatroomType } from '../../../../src/domain/entities/chatroom';
import { cliCommand, getCliInvocation } from '../../../cli/command-surface';
import { composeSystemPrompt } from '../../../generator';

export interface PromptContext {
  chatroomId: string;
  role: string;
  teamId?: string | undefined;
  teamName: string;
  teamRoles: string[];
  teamEntryPoint?: string | undefined;
  /** The Convex URL being used. If non-production, CLI commands will include env var override. */
  convexUrl?: string | undefined;
  /** The chatroom's resolved type. Absent reads as `main`. */
  chatroomType?: ChatroomType | undefined;
}

/**
 * Generate a full agent initialization prompt for UI display.
 * Delegates to composeSystemPrompt() to ensure custom agents receive
 * the same complete prompt as remote agents (classification guide,
 * role workflow, commands reference, etc.).
 */
export function generateAgentPrompt(context: PromptContext): string {
  const { chatroomId, role, teamId, teamName, teamRoles, teamEntryPoint, convexUrl, chatroomType } =
    context;
  return composeSystemPrompt({
    chatroomId,
    role,
    teamId,
    teamName,
    teamRoles,
    teamEntryPoint,
    convexUrl: convexUrl ?? '',
    agentType: 'custom',
    chatroomType,
  });
}

/**
 * Generate a short prompt for display in limited space
 */
export function generateShortPrompt(context: PromptContext): string {
  const { chatroomId, role, convexUrl } = context;
  const cli = getCliInvocation(convexUrl);
  return cliCommand(cli, 'get-next-task', `--chatroom-id="${chatroomId}" --role="${role}"`);
}
