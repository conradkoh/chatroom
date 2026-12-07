/**
 * Builds message-history command lines (`messages pages`, `messages download`)
 * that prompts share.
 */

import { cliCommand } from '../cli/command-surface';

export interface ProofOfVerificationParams {
  chatroomId?: string | undefined;
  role?: string | undefined;
  /** Resolved invocation for real commands (`chatroom` by default). */
  cli?: string | undefined;
}

export interface ProofOfVerificationDownloadParams extends ProofOfVerificationParams {
  /** Start message id of the page to begin from (omit = latest page). */
  pageId?: string | undefined;
  /** Earlier pages to include (omit = 0). */
  before?: number | undefined;
  /** Later pages to include (omit = 0). */
  after?: number | undefined;
}

/** Generate the `messages pages` command string. */
export function messagesPagesCommand(params: ProofOfVerificationParams = {}): string {
  const cli = params.cli ?? 'chatroom';
  const chatroomId = params.chatroomId ?? '<chatroom-id>';
  const role = params.role ?? '<role>';
  return cliCommand(cli, 'messages', `pages --chatroom-id="${chatroomId}" --role="${role}"`);
}

/** Generate the `messages download` command string (latest page by default). */
// fallow-ignore-next-line complexity
export function messagesDownloadCommand(params: ProofOfVerificationDownloadParams = {}): string {
  const cli = params.cli ?? 'chatroom';
  const chatroomId = params.chatroomId ?? '<chatroom-id>';
  const role = params.role ?? '<role>';
  const flags = [
    `--chatroom-id="${chatroomId}"`,
    `--role="${role}"`,
    ...(params.pageId !== undefined ? [`--page-id="${params.pageId}"`] : []),
    ...(params.before !== undefined ? [`--before=${params.before}`] : []),
    ...(params.after !== undefined ? [`--after=${params.after}`] : []),
  ];
  return cliCommand(cli, 'messages', `download ${flags.join(' ')}`);
}
