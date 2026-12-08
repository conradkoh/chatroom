import { cliCommand } from '../command-surface';

/**
 * Shared note: a prompt describes configured composition, never live presence.
 * Defined once so no team prompt drifts to implying who is online.
 */
export const AGENT_PRESENCE_NOTE =
  '**Agent presence:** This prompt does **not** tell you who is online. Other agents may be offline. Delegate code-changing work by handing off when appropriate; do not infer availability from team configuration or prior chat history.';

/**
 * Shared guidance for communicating between team roles.
 *
 * `cli` is the resolved invocation for the render; `chatroom message(s) send` is
 * prose naming the user-ingress command, so it stays literal on every surface.
 */
export function getInterRoleHandoffRule(cli: string): string {
  return [
    `- **When you need to send any message to another team role (including a short test or status message)** → Run \`${cliCommand(cli, 'handoff', '--next-role=<role>')}\`. This completes your current task. Do not use \`chatroom message(s) send\`: those are user-ingress commands that persist \`senderRole=user\` and \`type=message\`.`,
    `- **When you need to give the user an interim update and you still have work left on your current task** → Run \`${cliCommand(cli, 'notify-user')}\`. It posts a notice to the user and does not complete, reassign, or transition your task. Run it before you run \`handoff\`; after \`handoff\` it fails with \`NO_ACTIVE_TASK\`.`,
  ].join('\n');
}

/**
 * Shared note describing what the user can and cannot see. Defined once so the
 * planner and builder prompts do not drift apart.
 */
export function getUserHandoffVisibilityNote(): string {
  return 'Write a concise reply for the user. The user reads your handoff message and any `notify-user` notices, not session text or tool output.';
}
