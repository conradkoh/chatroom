/**
 * Shared ephemeral-specialist wording for trio-style team composition lines.
 *
 * The Trio and Trio v2 coordinator prompts differ only in their lead text.
 * This helper owns the shared specialist list formatting so the two prompts
 * cannot drift apart on the `none` fallback or the backtick list.
 */

import { isEphemeralAgentRole } from '@workspace/shared/domain/agent-role';

/**
 * Build a team composition line from a lead and the ephemeral specialists
 * among `members`. The lead is everything before the specialists colon.
 */
export function getSpecialistTeamCompositionLine(members: string[], lead: string): string {
  const specialists = members
    .filter((role) => isEphemeralAgentRole(role))
    .map((role) => `\`${role}\``)
    .join(', ');

  return `**Team composition:** ${lead}: ${specialists || 'none'}.`;
}
