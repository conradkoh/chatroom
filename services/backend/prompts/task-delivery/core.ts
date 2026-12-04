/**
 * Shared task-delivery prompt assembly: next steps, handoff templates, and
 * advertised handoff targets for permanent and ephemeral team agents.
 */

import { isRetiredAgentRole } from '@workspace/shared/domain/agent-role';
import type { ConversationMode } from '@workspace/shared/domain/conversation-mode';

import { isChatModeEntryPointUserTask } from './chat-mode-policy.js';
import { appendVerifierGateGuidance, shouldIncludeVerifierGate } from './verifier-gate-guidance.js';
import type { PrimaryDeliveryAttachments } from '../../src/domain/entities/message-attachments.js';
import { inferPrimaryHandoffTarget } from '../../src/domain/handoff/infer-primary-handoff-target';
import { cliCommand, type CommandSurface, getCliInvocation } from '../cli/command-surface';
import { handoffCommand } from '../cli/handoff/command';
import { getEnforcedHandoffTargets, listHandoffTemplatePairs } from '../cli/handoff-templates';
import {
  DEFAULT_HANDOFF_TEAM_ID,
  formatHandoffPairLabel,
  formatHandoffTemplateCommand,
} from '../cli/handoff-templates/pair';
import {
  appendNativeDeliveryHandoffTemplates as appendTaskDeliveryHandoffTemplates,
  formatDeliveredHandoffTemplateHeading,
  getDeliveredHandoffTemplatePair,
} from '../native/delivery-handoff-templates.js';

export interface TaskDeliveryParams {
  chatroomId: string;
  role: string;
  /** Resolved invocation for real commands; may carry the local Convex env prefix. */
  cli: string;
  /** Surface the render targets; placeholder examples are resolved from it. */
  commandSurface: CommandSurface;
  teamId?: string | undefined;
  task: { _id: string; content: string };
  message: { _id: string; senderRole: string } | null;
  availableHandoffTargets: string[];
  isEntryPoint?: boolean | undefined;
  sourceAttachments?: PrimaryDeliveryAttachments | undefined;
  standingInstructions?: string | null | undefined;
  conversationMode?: ConversationMode | undefined;
}

/** Single-handoff rule; `exampleCli` names the placeholder notify-user example (never carries the env prefix). */
function getSingleHandoffNote(exampleCli: string): string {
  return `When you finish this task, run \`handoff\` once; a handoff that returns an error does not count, so fix the error and run it again. When you need to update the user before you finish, run \`${cliCommand(exampleCli, 'notify-user')}\` with the notice on stdin. Use the same heredoc form as \`handoff\`, with the closing line exactly \`CHATROOM_NOTIFY_END\`. It does not complete the task.`;
}

function appendPrimaryHandoffInstructions(
  lines: string[],
  params: {
    chatroomId: string;
    role: string;
    cli: string;
    commandSurface: CommandSurface;
    teamId?: string | undefined;
    primaryTarget: string;
    senderRole?: string | undefined;
  }
): void {
  const senderNote = params.senderRole ? ` (task from \`${params.senderRole}\`)` : '';
  lines.push(
    `2. **When complete, you MUST run the handoff command as your final action this turn** — this completes your work and delivers it to \`${params.primaryTarget}\`${senderNote}:`
  );
  lines.push('', '```bash');
  lines.push(
    handoffCommand({
      chatroomId: params.chatroomId,
      role: params.role,
      nextRole: params.primaryTarget,
      cli: params.cli,
    })
  );
  lines.push('```', '');
  lines.push(buildPrimaryHandoffBodyGuidance(params));
  lines.push(
    '',
    getSingleHandoffNote(getCliInvocation({ surface: params.commandSurface, convexUrl: undefined }))
  );
}

const LAST_TOOL_CALL_SENTENCE =
  '**Run handoff as your last tool call, then end your turn immediately — no further tool calls after handoff.**';

/**
 * Body guidance for step 2, addressed by the exact (sender, recipient) pair.
 * When the role has no template for the primary target, fall back to a
 * free-form message instruction.
 */
function buildPrimaryHandoffBodyGuidance(params: {
  role: string;
  teamId?: string | undefined;
  primaryTarget: string;
}): string {
  const pair = getDeliveredHandoffTemplatePair(params.teamId, params.role, params.primaryTarget);
  if (!pair) {
    return `No handoff template is defined for \`${params.role}\` → \`${params.primaryTarget}\`; write a complete free-form message. The closing line must be exactly \`CHATROOM_HANDOFF_END\` (not \`EOF\`). ${LAST_TOOL_CALL_SENTENCE}`;
  }

  const pairLabel = formatHandoffPairLabel(pair);
  const heading = formatDeliveredHandoffTemplateHeading(pair);
  return `Fill in the message using the ${pairLabel} template (the "${heading}" block in \`<handoff-templates>\` below); do not use a template addressed to a different recipient. Replace \`[Your message here]\` with the message body only: start at the first \`## \` section heading of the template and stop at the last body section. Do not include the template notice, any \`### Handoff template\` heading, the template title line, or any section after the body (the command instructions). The closing line must be exactly \`CHATROOM_HANDOFF_END\` (not \`EOF\`). ${LAST_TOOL_CALL_SENTENCE}`;
}

function getTaskSenderRole(message: { senderRole: string } | null | undefined): string | undefined {
  const senderRole = message?.senderRole;
  return senderRole && !isRetiredAgentRole(senderRole) ? senderRole : undefined;
}

function appendTaskDeliveryNextSteps(
  lines: string[],
  params: Pick<
    TaskDeliveryParams,
    | 'chatroomId'
    | 'role'
    | 'cli'
    | 'commandSurface'
    | 'teamId'
    | 'message'
    | 'availableHandoffTargets'
    | 'isEntryPoint'
  >
): void {
  const {
    chatroomId,
    role,
    cli,
    commandSurface,
    teamId,
    message,
    availableHandoffTargets,
    isEntryPoint,
  } = params;
  const senderRole = getTaskSenderRole(message);
  const enforcedTargets = getEnforcedHandoffTargets(teamId, role);
  const primaryTarget = inferPrimaryHandoffTarget({
    senderRole,
    role,
    availableHandoffTargets,
    isEntryPoint,
    // Enforced teams return work upstream (`returnsTo[0]`); advisory teams omit it.
    upstreamRole: enforcedTargets?.[0],
  });

  lines.push('', '<next-steps>', '1. Work on the task above.');

  if (primaryTarget) {
    appendPrimaryHandoffInstructions(lines, {
      chatroomId,
      role,
      cli,
      commandSurface,
      teamId,
      primaryTarget,
      senderRole,
    });
    lines.push('', '</next-steps>');
    return;
  }

  lines.push(
    '2. **When complete, you MUST run a handoff command from `<handoffs>` below as your final action this turn. Run handoff last, then end your turn immediately — no further tool calls after handoff.**',
    '',
    getSingleHandoffNote(getCliInvocation({ surface: commandSurface, convexUrl: undefined })),
    '',
    '</next-steps>'
  );
}

function appendTaskDeliveryHandoffTargets(
  lines: string[],
  params: Pick<
    TaskDeliveryParams,
    'chatroomId' | 'role' | 'cli' | 'teamId' | 'availableHandoffTargets'
  >
): void {
  const { chatroomId, role, cli, teamId, availableHandoffTargets } = params;
  if (availableHandoffTargets.length === 0) return;

  lines.push('');
  lines.push('<handoffs>');
  lines.push('Other handoff targets (if you need a different recipient than step 2):');
  lines.push('');

  for (const target of availableHandoffTargets) {
    const pair = getDeliveredHandoffTemplatePair(teamId, role, target);
    lines.push(
      pair
        ? `**${target}** — template: ${formatHandoffPairLabel(pair)}`
        : `**${target}** — no template (free-form)`
    );
    lines.push('```bash');
    lines.push(handoffCommand({ chatroomId, role, nextRole: target, cli }));
    lines.push('```', '');
  }

  lines.push('</handoffs>');
}

/** Next steps, generic templates, and advertised handoff targets. */
export function appendTaskDeliveryHandoffSections(
  lines: string[],
  params: Pick<
    TaskDeliveryParams,
    | 'chatroomId'
    | 'role'
    | 'cli'
    | 'commandSurface'
    | 'teamId'
    | 'message'
    | 'availableHandoffTargets'
    | 'isEntryPoint'
    | 'conversationMode'
  >
): void {
  const activeHandoffTargets = params.availableHandoffTargets.filter(
    (target) => !isRetiredAgentRole(target)
  );
  const activeParams = { ...params, availableHandoffTargets: activeHandoffTargets };

  // Every chat-mode task gets the code-template instruction, regardless of the
  // sender, role, or entry-point status. Custom teams without catalog pairs
  // skip it because there is no template command to run.
  if (params.conversationMode === 'chat') {
    const hasCatalogPairs = listHandoffTemplatePairs(params.teamId, params.role).length > 0;
    if (hasCatalogPairs) {
      const viewCodeTemplate = formatHandoffTemplateCommand(
        'view-template',
        {
          teamId: params.teamId ?? DEFAULT_HANDOFF_TEAM_ID,
          fromRole: params.role,
          toRole: '<recipient-role>',
        },
        params.cli,
        'code'
      );
      lines.push(
        '',
        `**Before you start writing or changing code in this Chat-mode task, read the code-mode handoff template. Use it in place of the Chat-mode template: run \`${viewCodeTemplate}\` for the recipient you will hand off to. Do not keep using the Chat-mode handoff template once you begin coding.**`
      );
    }
  }

  if (
    isChatModeEntryPointUserTask({
      conversationMode: params.conversationMode,
      isEntryPoint: params.isEntryPoint,
      senderRole: params.message?.senderRole,
    })
  ) {
    lines.push('');
    lines.push('<chat-mode>');
    lines.push('## Conversational Mode (Chat)');
    lines.push('');
    lines.push(
      '**Answer the user directly and concisely by default. Chat mode changes the recommended ceremony, not your team capabilities or handoff authority, and it does not skip the *Answer first, then work* rule. If the request requires team work, you may hand off to any advertised team target (for example, builder).**'
    );
    lines.push(
      'When your response is ready, run the final handoff command below to deliver it to the user.'
    );
    lines.push('</chat-mode>');
  }

  if (
    shouldIncludeVerifierGate({
      isEntryPoint: params.isEntryPoint,
      availableHandoffTargets: activeHandoffTargets,
    })
  ) {
    appendVerifierGateGuidance(lines, {
      reworkRole:
        activeHandoffTargets.find((target) => target.trim().toLowerCase() === 'builder') ??
        activeHandoffTargets.find((target) => target.trim().toLowerCase() === 'specifier') ??
        null,
      cli: getCliInvocation({ surface: params.commandSurface, convexUrl: undefined }),
    });
  }

  appendTaskDeliveryNextSteps(lines, activeParams);
  appendTaskDeliveryHandoffTemplates(lines, {
    teamId: params.teamId,
    role: params.role,
    chatroomId: params.chatroomId,
    cli: params.cli,
    commandSurface: params.commandSurface,
    conversationMode: params.conversationMode,
  });
  appendTaskDeliveryHandoffTargets(lines, activeParams);
}
