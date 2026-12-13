import { describe, expect, test } from 'vitest';

import { listHandoffTemplatePairs, renderHandoffTemplate } from '../../cli/handoff-templates';

const SPECIALISTS = [
  'architect',
  'prompt-engineer',
  'product-manager',
  'uiux-engineer',
  'triage',
  'researcher',
  'reviewer',
  'game-asset-designer',
  'verifier',
] as const;

const trioV2Pairs = listHandoffTemplatePairs('trio-v2');

function render(fromRole: string, toRole: string): string {
  const template = renderHandoffTemplate(
    { teamId: 'trio-v2', fromRole, toRole },
    { chatroomId: 'test-chatroom-id' }
  );
  if (!template) {
    throw new Error(`no handoff template for trio-v2:${fromRole}->${toRole}`);
  }
  return template;
}

describe('trio-v2 handoff template snapshots', () => {
  test('renders every pair with a template', () => {
    for (const pair of trioV2Pairs) {
      const template = renderHandoffTemplate(pair, { chatroomId: 'test-chatroom-id' });
      if (template !== null) {
        expect(template).toMatchSnapshot(`${pair.fromRole}->${pair.toRole}`);
      }
    }
  });

  test('declares the enforced graph including the nine specialist returns', () => {
    const pairs = trioV2Pairs.map((pair) => `${pair.fromRole}→${pair.toRole}`);
    expect(pairs).toContain('coordinator→prime');
    expect(pairs).toContain('coordinator→refine');
    expect(pairs).toContain('prime→refine');
    for (const specialist of SPECIALISTS) {
      expect(pairs).toContain(`${specialist}→coordinator`);
    }
  });

  test('the refine return has no rendered template', () => {
    expect(
      renderHandoffTemplate({
        teamId: 'trio-v2',
        fromRole: 'refine',
        toRole: 'coordinator',
      })
    ).toBeNull();
  });

  test('the coordinator prime brief carries requirements, documents, and acceptance criteria', () => {
    const body = render('coordinator', 'prime');
    expect(body).toContain('## User requirements');
    expect(body).toContain('## Documents');
    expect(body).toContain('## Acceptance criteria');
  });

  test('the prime refine handoff carries the change range and verification run', () => {
    const body = render('prime', 'refine');
    expect(body).toContain('## Change range');
    expect(body).toContain('## Verification run');
  });

  test('the coordinator refine brief carries the change range and findings', () => {
    const body = render('coordinator', 'refine');
    expect(body).toContain('## Change range');
    expect(body).toContain('## Findings to fix');
  });

  test('the prime blocker report names the decision needed', () => {
    expect(render('prime', 'coordinator')).toContain('## Decision needed');
  });

  test('the coordinator reviewer request names prime and refine, not the builder slice', () => {
    const body = render('coordinator', 'reviewer');
    expect(body).toContain('a `prime` or `refine` change has just completed');
    expect(body).toContain('`prime` or `refine` already verified with a test or command');
    expect(body).not.toContain('builder slice');
    expect(body).not.toContain('the builder already verified');
  });

  test('the coordinator verifier request carries the deliverable type', () => {
    expect(render('coordinator', 'verifier')).toContain('## Deliverable type');
  });

  test('the coordinator user reply names no Trio work role', () => {
    const body = render('coordinator', 'user');
    expect(body).toContain('## Decisions');
    expect(body).toContain('## Risks');
    expect(body).not.toContain('specifier');
    expect(body).not.toContain('builder');
  });

  test('every rendered non-free-form body is nonempty', () => {
    for (const pair of trioV2Pairs) {
      const template = renderHandoffTemplate(pair, { chatroomId: 'test-chatroom-id' });
      if (pair.fromRole === 'refine' && pair.toRole === 'coordinator') {
        expect(template).toBeNull();
      } else {
        expect(template?.trim()).toBeTruthy();
      }
    }
  });
});
