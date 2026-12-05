import { describe, expect, test } from 'vitest';

import { USER_REPLY_DECISIONS_HEADING } from './user-reply-template';
import { listHandoffTemplatePairs, renderHandoffTemplate } from '../cli/handoff-templates';

const replyPairs = [
  ['trio', 'coordinator'],
  ['duo', 'planner'],
  ['solo', 'solo'],
] as const;

const REQUIRED_TEXT = [
  USER_REPLY_DECISIONS_HEADING,
  'None.',
  'Key Technical Decisions',
  'Key Tradeoffs',
  'Deviations',
  'Tech Debt Observed',
  'Unresolved Decisions',
  'Manual steps',
  'Anomalies',
  'Blockers / questions',
  'Missing or unmet',
  'Escalation item',
];

describe('user reply template', () => {
  test.each(replyPairs)('%s %s replies with decisions and risks', (teamId, fromRole) => {
    const pair = listHandoffTemplatePairs(teamId).find(
      (candidate) => candidate.fromRole === fromRole && candidate.toRole === 'user'
    );
    if (!pair) throw new Error(`no user reply template for ${teamId}:${fromRole}`);
    const output = renderHandoffTemplate(pair);
    if (!output) throw new Error(`no rendered user reply for ${teamId}:${fromRole}`);

    for (const text of REQUIRED_TEXT) expect(output).toContain(text);
    expect(output).not.toContain('## Proof of Completion');
    expect(output).not.toContain('## Key Technical Decisions');
  });
});
