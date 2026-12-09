/**
 * Builds message-history command lines (`messages sessions`, `messages download`)
 * that prompts share.
 */

import { cliCommand } from '../cli/command-surface';

export interface MessagesCommandParams {
  chatroomId?: string | undefined;
  role?: string | undefined;
  /** Resolved invocation for real commands (`chatroom` by default). */
  cli?: string | undefined;
}

export interface MessagesDownloadCommandParams extends MessagesCommandParams {
  /** Conversation session to download, by its New Session marker message id. */
  sessionId?: string | undefined;
}

/** Generate the `messages sessions` command string. */
export function messagesSessionsCommand(params: MessagesCommandParams = {}): string {
  const cli = params.cli ?? 'chatroom';
  const chatroomId = params.chatroomId ?? '<chatroom-id>';
  const role = params.role ?? '<role>';
  return cliCommand(cli, 'messages', `sessions --chatroom-id="${chatroomId}" --role="${role}"`);
}

/** Generate the `messages download` command string (latest session when no id is given). */
// fallow-ignore-next-line complexity
export function messagesDownloadCommand(params: MessagesDownloadCommandParams = {}): string {
  const cli = params.cli ?? 'chatroom';
  const chatroomId = params.chatroomId ?? '<chatroom-id>';
  const role = params.role ?? '<role>';
  const flags = [
    `--chatroom-id="${chatroomId}"`,
    `--role="${role}"`,
    ...(params.sessionId !== undefined ? [`--session-id="${params.sessionId}"`] : []),
  ];
  return cliCommand(cli, 'messages', `download ${flags.join(' ')}`);
}
