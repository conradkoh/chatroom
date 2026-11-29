/**
 * Command generators for the grounding CLI group.
 *
 * Single source of truth for every `chatroom grounding …` example and actual
 * command, mirroring `cli/plan/command.ts`.
 *
 * Consumed by the grounding prompt modules.
 */

import type { GroundingPublishParams, GroundingReadParams } from '../../types/cli';
import { cliCommand, getCliInvocation } from '../command-surface';
import {
  formatStdinHeredocCommand,
  GROUNDING_STDIN_DELIMITER,
  HANDOFF_MESSAGE_MARKER,
} from '../stdin-heredoc';

/** Body placeholder naming the view-template command; an example, so it never carries the env prefix. */
function groundingBodyPlaceholder(params: GroundingPublishParams): string {
  const exampleCli = getCliInvocation({
    surface: params.commandSurface ?? 'main',
    convexUrl: undefined,
  });
  return `[Your grounding markdown here — paste the filled template from \`${cliCommand(exampleCli, 'grounding', 'view-template')}\`]`;
}

function withDefaults(params: {
  cli: string;
  chatroomId?: string | undefined;
  role?: string | undefined;
}): { cli: string; chatroomId: string; role: string } {
  return {
    cli: params.cli,
    chatroomId: params.chatroomId ?? '<chatroom-id>',
    role: params.role ?? '<role>',
  };
}

export function groundingPublishCommand(params: GroundingPublishParams): string {
  const { cli, chatroomId, role } = withDefaults(params);
  const commandPrefix = cliCommand(
    cli,
    'grounding',
    `publish --chatroom-id="${chatroomId}" --role="${role}"`
  );
  return formatStdinHeredocCommand(
    commandPrefix,
    GROUNDING_STDIN_DELIMITER,
    groundingBodyPlaceholder(params),
    { messageMarker: HANDOFF_MESSAGE_MARKER }
  );
}

export function groundingReadCommand(params: GroundingReadParams): string {
  const { cli, chatroomId, role } = withDefaults(params);
  const groundingId = params.groundingId ?? '<grounding-id>';
  return cliCommand(
    cli,
    'grounding',
    `read --chatroom-id="${chatroomId}" --role="${role}" --grounding-id="${groundingId}"`
  );
}
