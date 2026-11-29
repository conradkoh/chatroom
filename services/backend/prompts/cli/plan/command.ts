/**
 * Command generators for the plan CLI group.
 *
 * Single source of truth for every `chatroom plan …` example and actual
 * command, mirroring `cli/notify-user/command.ts`.
 */

import type { PlanPublishParams, PlanReadParams } from '../../types/cli';
import { cliCommand, getCliInvocation } from '../command-surface';
import {
  formatStdinHeredocCommand,
  HANDOFF_MESSAGE_MARKER,
  PLAN_STDIN_DELIMITER,
} from '../stdin-heredoc';

/** Body placeholder naming the view-template command; an example, so it never carries the env prefix. */
function planBodyPlaceholder(params: PlanPublishParams): string {
  const exampleCli = getCliInvocation({
    surface: params.commandSurface ?? 'main',
    convexUrl: undefined,
  });
  return `[Your plan markdown here — paste the filled template from \`${cliCommand(exampleCli, 'plan', 'view-template')}\`]`;
}

function valueOrDefault(value: string | undefined, fallback: string): string {
  return value ?? fallback;
}

function commandDefaults(params: {
  cli?: string | undefined;
  chatroomId?: string | undefined;
  role?: string | undefined;
}): { cli: string; chatroomId: string; role: string } {
  return {
    cli: valueOrDefault(params.cli, 'chatroom'),
    chatroomId: valueOrDefault(params.chatroomId, '<chatroom-id>'),
    role: valueOrDefault(params.role, '<role>'),
  };
}

export function planPublishCommand(params: PlanPublishParams): string {
  const { cli, chatroomId, role } = commandDefaults(params);
  const commandPrefix = cliCommand(
    cli,
    'plan',
    `publish --chatroom-id="${chatroomId}" --role="${role}"`
  );
  return formatStdinHeredocCommand(
    commandPrefix,
    PLAN_STDIN_DELIMITER,
    planBodyPlaceholder(params),
    {
      messageMarker: HANDOFF_MESSAGE_MARKER,
    }
  );
}

export function planReadCommand(params: PlanReadParams): string {
  const { cli, chatroomId, role } = commandDefaults(params);
  const planId = valueOrDefault(params.planId, '<plan-id>');
  const phase = params.phase ? ` --phase="${params.phase}"` : '';
  return cliCommand(
    cli,
    'plan',
    `read --chatroom-id="${chatroomId}" --role="${role}" --plan-id="${planId}"${phase}`
  );
}
