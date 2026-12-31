import { isProductionConvexUrl } from '@workspace/backend/prompts/utils/env.js';

/** The host daemon start command, spelled exactly as `src/index.ts` parses it. */
// fallow-ignore-next-line unused-export
export const MACHINE_DAEMON_START_COMMAND = 'chatroom machine daemon start';

/** The local machine identity reset command, spelled exactly as `src/index.ts` parses it. */
export const MACHINE_RESET_COMMAND = 'chatroom machine reset';

/**
 * Daemon start command with the owner option, shown as a hint when no owner
 * is known. The flag is optional on daemon start, but hints still name it so
 * callers enforce the credential owner explicitly.
 */
export const MACHINE_DAEMON_START_HINT = 'chatroom machine daemon start --owner-user-id <userId>';

/** Auth login command with the required owner option, shown as a hint when no owner is known. */
export const AUTH_LOGIN_HINT = 'chatroom auth login --owner-user-id <userId>';

/** Format the daemon start command for one expected credential owner. */
export function formatMachineDaemonStartCommand(ownerUserId: string): string {
  return `${MACHINE_DAEMON_START_COMMAND} --owner-user-id ${ownerUserId}`;
}

/**
 * Format a copy-pasteable `chatroom auth login` command with env var prefixes
 * for non-production environments.
 *
 * When CHATROOM_WEB_URL is set (e.g. by the local launcher), both vars are
 * included so the user can paste the command into a fresh terminal.
 */
export function formatAuthLoginCommand(
  convexUrl: string,
  ownerUserId: string,
  env: Record<string, string | undefined> = process.env
): string {
  const command = `chatroom auth login --owner-user-id ${ownerUserId}`;
  if (isProductionConvexUrl(convexUrl)) {
    return command;
  }

  const webUrl = env.CHATROOM_WEB_URL;
  if (webUrl) {
    return `CHATROOM_WEB_URL=${webUrl} CHATROOM_CONVEX_URL=${convexUrl} ${command}`;
  }

  return `CHATROOM_CONVEX_URL=${convexUrl} ${command}`;
}
