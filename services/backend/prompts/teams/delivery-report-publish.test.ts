import { describe, expect, test } from 'vitest';

import { listHandoffTemplatePairs, renderHandoffTemplate } from '../cli/handoff-templates';

type HandoffPair = ReturnType<typeof listHandoffTemplatePairs>[number];

function getPair(teamId: string, fromRole: string, toRole: string): HandoffPair {
  const pair = listHandoffTemplatePairs(teamId).find(
    (candidate) => candidate.fromRole === fromRole && candidate.toRole === toRole
  );
  if (!pair) throw new Error(`no template pair for ${teamId}:${fromRole}->${toRole}`);
  return pair;
}

function render(teamId: string, fromRole: string, toRole: string): string {
  const output = renderHandoffTemplate(getPair(teamId, fromRole, toRole), {
    chatroomId: 'test-chatroom-id',
  });
  if (!output) throw new Error(`no template for ${teamId}:${fromRole}->${toRole}`);
  return output;
}

describe('delivery report handoffs', () => {
  test.each([
    ['trio', 'builder', 'specifier'],
    ['duo', 'builder', 'planner'],
    ['trio', 'specifier', 'coordinator'],
  ])('%s %s to %s publishes a note report and sends a short body', (team, from, to) => {
    const output = render(team, from, to);
    const shortBody = output.slice(output.indexOf('The handoff body —'));
    expect(output).toContain('chatroom document publish');
    expect(output).toContain(`--role="${from}"`);
    expect(output).toContain('--kind note');
    expect(output).toContain('# Delivery report: ');
    expect(output).toContain('The handoff body —');
    expect(shortBody).toContain('## Summary');
    expect(shortBody).toContain('## Document ids');
    expect(shortBody).toContain('## Escalation items');
    expect(shortBody).not.toContain('## Proof of Completion');
    if (from === 'specifier') {
      expect(shortBody).toContain('## Delivery reports');
      expect(shortBody).toContain('delivered | partial | blocked');
    }
  });

  test.each([
    ['trio', 'coordinator'],
    ['duo', 'planner'],
    ['solo', 'solo'],
  ])('%s %s verifier request relays delivery reports', (teamId, fromRole) => {
    expect(render(teamId, fromRole, 'verifier')).toContain('## Delivery reports');
  });
});
