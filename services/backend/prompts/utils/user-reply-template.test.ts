import { describe, expect, test } from 'vitest';

import { USER_REPLY_DECISIONS_HEADING } from './user-reply-template';
import { listHandoffTemplatePairs, renderHandoffTemplate } from '../cli/handoff-templates';

const replyPairs = [
  ['trio', 'coordinator'],
  ['duo', 'planner'],
  ['solo', 'solo'],
] as const;

const DECISIONS_PART = '**Decisions and risks**';

function renderPair(teamId: string, fromRole: string, toRole: string): string {
  const pair = listHandoffTemplatePairs(teamId).find(
    (candidate) => candidate.fromRole === fromRole && candidate.toRole === toRole
  );
  if (!pair) throw new Error(`no template for ${teamId}:${fromRole}->${toRole}`);
  const output = renderHandoffTemplate(pair, { chatroomId: 'test-chatroom-id' });
  if (!output) throw new Error(`no rendered template for ${teamId}:${fromRole}->${toRole}`);
  return output;
}

describe('user reply template', () => {
  test('heading constant is the literal decisions-and-risks part', () => {
    expect(USER_REPLY_DECISIONS_HEADING).toBe(DECISIONS_PART);
  });

  test.each(replyPairs)('%s %s reply names every source and the None. rule', (teamId, fromRole) => {
    const reply = renderPair(teamId, fromRole, 'user');
    expect(reply).toContain(DECISIONS_PART);
    expect(reply).toContain('Fill **Decisions and risks** from these sources.');
    expect(reply).toContain(
      'Use the builder report sections: Anomalies, Blockers / questions, and Notes for review.'
    );
    expect(reply).toContain("Use the verifier's Missing or unmet items");
    expect(reply).toContain('Use your own decisions when no report records one.');
    expect(reply).toContain('None.');
    expect(reply).not.toContain('## Proof of Completion');
    expect(reply).not.toContain('## Key Technical Decisions');
  });

  test('trio coordinator can read both delivery reports', () => {
    expect(renderPair('trio', 'coordinator', 'user')).toContain(
      'Fill **Decisions and risks** from these sources.'
    );
  });

  test('duo planner can fill decisions and risks from the builder report', () => {
    const reply = renderPair('duo', 'planner', 'user');
    const builder = renderPair('duo', 'builder', 'planner');
    expect(reply).toContain(
      'Use the builder report sections: Anomalies, Blockers / questions, and Notes for review.'
    );
    for (const section of ['## Anomalies', '## Blockers / questions', '## Notes for review']) {
      expect(builder).toContain(section);
    }
  });

  test('solo can fill decisions and risks without a delivery report', () => {
    const reply = renderPair('solo', 'solo', 'user');
    expect(reply).toContain('Use your own decisions when no report records one.');
    expect(reply).toContain("Use the verifier's Missing or unmet items");
  });
});
