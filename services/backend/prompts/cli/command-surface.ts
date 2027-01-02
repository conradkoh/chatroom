/**
 * Single source of the agent-facing CLI invocation.
 *
 * Every prompt and skill emits CLI text through `cliCommand`, so every render uses
 * one invocation token: `chatroom`, with the local Convex env prefix when the render
 * names a non-production URL.
 *
 * Shared mechanic: this lives in `prompts/cli/`, outside `prompts/teams/`, so any
 * team folder may import it without breaking team-prompt isolation.
 */

import { getCliEnvPrefix } from '../utils/env';

/** Every top-level group the prompt layer may emit, and the CLI registers. */
// fallow-ignore-next-line unused-export
export const AGENT_COMMAND_GROUPS = [
  'get-next-task',
  'handoff',
  'notify-user',
  'complete',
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

/**
 * Root invocation for one render: `${getCliEnvPrefix(convexUrl)}chatroom`.
 *
 * The prefix is empty in production and for `undefined`. Pass `undefined` for
 * example/placeholder commands, which must not carry the env prefix.
 */
export function getCliInvocation(convexUrl: string | undefined): string {
  return `${getCliEnvPrefix(convexUrl)}chatroom`;
}

/** One command: `${cli} ${group}`, plus ` ${rest}` when `rest` is given. */
export function cliCommand(cli: string, group: AgentCommandGroup, rest?: string): string {
  return rest === undefined ? `${cli} ${group}` : `${cli} ${group} ${rest}`;
}

/** One `<cli> <subcommand>` command with the current room and role context. */
export type CmdHelper = (subcommand: string) => string;

/** Build a `<cli> <subcommand>` command string with the current room/role context. */
export function buildCmdHelper(cli: string, chatroomIdArg: string, roleArg: string): CmdHelper {
  return (subcommand: string) =>
    `\`${cli} ${subcommand} --chatroom-id=${chatroomIdArg} --role=${roleArg}\``;
}
