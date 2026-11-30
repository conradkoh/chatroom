/**
 * Single source of the agent-facing CLI invocation.
 *
 * Every prompt and skill emits CLI text through `cliCommand`, so the main and
 * breakout renders of the same role differ only in the invocation token:
 * `chatroom` (with the local Convex env prefix) versus `chatroom breakout`.
 *
 * Shared mechanic: this lives in `prompts/cli/`, outside `prompts/teams/`, so any
 * team folder may import it without breaking team-prompt isolation.
 */

import { getCliEnvPrefix } from '../utils/env';

/** The two CLI surfaces a render can target. */
export type CommandSurface = 'main' | 'breakout';

/**
 * Every top-level group the prompt layer may emit. The CLI registers each group
 * under `chatroom` and under `chatroom breakout` (P5).
 */
// fallow-ignore-next-line unused-export
export const AGENT_COMMAND_GROUPS = [
  'get-next-task',
  'handoff',
  'notify-user',
  'plan',
  'grounding',
  'backlog',
  'task',
  'skill',
  'messages',
  'get-system-prompt',
  'get-role-guidance',
  'register-agent',
  'agentic-query',
  'generate-image',
  'generate-3d',
  'slice-image',
  'remove-image-background',
  'document',
] as const;
export type AgentCommandGroup = (typeof AGENT_COMMAND_GROUPS)[number];

/** The breakout group token: breakout commands are `chatroom breakout <command>`. */
const BREAKOUT_COMMAND_GROUP = 'breakout';

/**
 * Root invocation for one surface.
 *
 * - `main`: `${getCliEnvPrefix(convexUrl)}chatroom` (the prefix is empty in production)
 * - `breakout`: `chatroom breakout` — the container environment already carries
 *   `CHATROOM_CONVEX_URL`, so it is never inlined into container commands.
 *
 * Pass `convexUrl: undefined` for example/placeholder commands, which must not
 * carry the env prefix on either surface.
 */
export function getCliInvocation(input: {
  surface: CommandSurface;
  convexUrl: string | undefined;
}): string {
  return input.surface === 'breakout'
    ? `chatroom ${BREAKOUT_COMMAND_GROUP}`
    : `${getCliEnvPrefix(input.convexUrl)}chatroom`;
}

/** One command: `${cli} ${group}`, plus ` ${rest}` when `rest` is given. */
export function cliCommand(cli: string, group: AgentCommandGroup, rest?: string): string {
  return rest === undefined ? `${cli} ${group}` : `${cli} ${group} ${rest}`;
}
