import {
  getGeneralCommandsReferenceContent,
  type GeneralKnowledgeParams,
} from './general-knowledge';
import type { ChatroomType } from '../../src/domain/entities/chatroom';
import { cliCommand } from '../cli/command-surface';
import { getNextTaskCommand } from '../cli/get-next-task/command';
import { getNextTaskReminder } from '../cli/get-next-task/reminder';
import { handoffCommand } from '../cli/handoff/command';
import { notifyUserCommand } from '../cli/notify-user/command';
import type { PromptSection } from '../types/sections';
import { createSection } from '../types/sections';

/**
 * Body-fill guidance for the commands reference, naming the sender → recipient
 * heading the agent must use for the pair it hands off to.
 */
function getHandoffBodyGuidance(role: string): string {
  return `Fill in the message using the \`<handoff-templates>\` block headed "### Handoff template \`${role}\` → \`<recipient>\`" for the recipient you hand off to. Replace \`[Your message here]\` with that template's body. The closing line must be exactly \`CHATROOM_HANDOFF_END\` (not \`EOF\`).`;
}
export interface CommandsReferenceParams extends GeneralKnowledgeParams {
  /** The room type. Only an ephemeral room advertises `chatroom complete`. */
  chatroomType?: ChatroomType | undefined;
}

/** Ephemeral-only completion example and its after-effect. A main chatroom gets no text. */
function getCompleteChatroomContent(params: CommandsReferenceParams, native: boolean): string {
  if (params.chatroomType !== 'ephemeral') return '';
  const command = cliCommand(
    params.cli,
    'complete',
    `--chatroom-id="${params.chatroomId}" --role="${params.role}"`
  );
  const afterEffect = native
    ? 'Send no handoff. This is the one case that overrides the mandatory handoff.'
    : 'Send no handoff. Run no further `get-next-task`. This is the one case that overrides the mandatory handoff and the `get-next-task` loop.';
  return `\n**Mark the current ephemeral chatroom complete:**\n\`\`\`bash\n${command}\n\`\`\`\nThis command completes the chatroom and stops its agents. Stop the session after a successful completion. ${afterEffect}\n`;
}

function handoffContent(params: CommandsReferenceParams, native: boolean): string {
  const handoffCmd = handoffCommand({
    chatroomId: params.chatroomId,
    role: params.role,
    nextRole: '<target>',
    cli: params.cli,
  });
  return `### Commands

**Complete chatroom task and hand off:**
\`\`\`bash
${handoffCmd}
\`\`\`

${getHandoffBodyGuidance(params.role)}

Attach files only with \`--next-role=user\`: \`--attach-file=<path>\` (repeatable, up to 10 files, 10 MiB each, allowed types only).

**Send the user an interim update (does not complete your task):**
\`\`\`bash
${notifyUserCommand({ chatroomId: params.chatroomId, role: params.role, cli: params.cli })}
\`\`\`
When you need to tell the user about a status change or an external wait, run \`notify-user\` before you run \`handoff\`. Do this while you keep working on your current task, for example while you wait on CI. It does not complete, reassign, or transition your task. When you cannot continue until the user answers, run \`handoff\` to \`user\` with the question instead. When your work on the task is complete, run \`handoff\` once; do not run a second \`handoff\` to report progress. The closing line of the \`notify-user\` heredoc must be exactly \`CHATROOM_NOTIFY_END\`.
${native ? '\n**Do not run `register-agent`** — your session was registered when the harness started.\n' : `\n**Continue receiving messages after \`handoff\`:**\n\`\`\`\n${getNextTaskCommand({ chatroomId: params.chatroomId, role: params.role, cli: params.cli })}\n\`\`\`\n\n${getNextTaskReminder()}\n`}${getCompleteChatroomContent(params, native)}
${native ? '' : `\n${getGeneralCommandsReferenceContent(params)}`}`;
}
export function getCommandsReferenceSection(params: CommandsReferenceParams): PromptSection {
  return createSection('commands-reference', 'knowledge', handoffContent(params, false));
}
export function getNativeCommandsReferenceSection(params: CommandsReferenceParams): PromptSection {
  return createSection('commands-reference-native', 'knowledge', handoffContent(params, true));
}
