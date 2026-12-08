import { getTeamPreset } from '@workspace/shared/domain/team-presets';

import { groundingReadCommand } from './command';

const FENCE = '```';

/** Heading that opens the grounding reference block appended to a handoff template. */
export const GROUNDING_REFERENCE_HEADING = '### Grounding reference';

export interface GroundingReferencePair {
  teamId: string;
  fromRole: string;
  toRole: string;
}

/**
 * True when a handoff template must carry the `## Grounding` reference: every
 * entry-point delegation to a non-user recipient, plus trio `specifier` → `builder`
 * and trio-v2 `prime` → `refine`. Report templates back to the delegator and
 * every template to `user` do not.
 */
// fallow-ignore-next-line complexity
export function pairCarriesGroundingReference(pair: GroundingReferencePair): boolean {
  const preset = getTeamPreset(pair.teamId);
  if (preset !== undefined && preset.entryPoint === pair.fromRole && pair.toRole !== 'user') {
    return true;
  }
  if (pair.teamId === 'trio' && pair.fromRole === 'specifier' && pair.toRole === 'builder') {
    return true;
  }
  return pair.teamId === 'trio-v2' && pair.fromRole === 'prime' && pair.toRole === 'refine';
}

/** The reference block appended after the handoff body. Its fenced section is pasted verbatim into the sender's message. */
export function getGroundingReferenceBlock(q: {
  chatroomId?: string | undefined;
  toRole: string;
  cli?: string | undefined;
}): string {
  const chatroomId = q.chatroomId ?? '<chatroom-id>';
  const readCommand = groundingReadCommand({
    cli: q.cli ?? 'chatroom',
    chatroomId,
    role: q.toRole,
    groundingId: '<groundingId>',
  });
  return [
    GROUNDING_REFERENCE_HEADING,
    'Add this section to your message. Replace the placeholder with the id of the newest grounding message you published for this request, or write `None.`.',
    '',
    `${FENCE}markdown`,
    '## Grounding',
    'Grounding ID: <groundingId>, or `None.`',
    `Read it: \`${readCommand}\``,
    'It records factual observations from an earlier pass.',
    FENCE,
  ].join('\n');
}
