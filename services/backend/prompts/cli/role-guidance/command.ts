/**
 * Command generator for get-role-guidance CLI command.
 */

import { cliCommand, type CommandSurface } from '../command-surface';

export interface RoleGuidanceCommandParams {
  chatroomId?: string | undefined;
  role?: string | undefined;
  /** Resolved invocation for the real command (`chatroom` by default). */
  cli?: string | undefined;
  /** Surface for placeholder examples that name other commands (default `main`). */
  commandSurface?: CommandSurface | undefined;
}

/** Generate the get-role-guidance command string. */
export function roleGuidanceCommand(params: RoleGuidanceCommandParams = {}): string {
  const cli = params.cli ?? 'chatroom';
  const chatroomId = params.chatroomId ?? '<chatroom-id>';
  const role = params.role ?? '<role>';
  return cliCommand(cli, 'get-role-guidance', `--chatroom-id="${chatroomId}" --role="${role}"`);
}
