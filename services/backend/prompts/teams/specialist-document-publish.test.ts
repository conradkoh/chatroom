import { describe, expect, test } from 'vitest';

import { defaultDocumentKindForRole } from '../../src/domain/entities/document';
import { listHandoffTemplatePairs, renderHandoffTemplate } from '../cli/handoff-templates';

/**
 * Every specialist report template publishes its document and hands back only
 * the short body. The kind is read from the entity so no test restates the
 * author matrix; the entry point is the only recipient of a report.
 */
const SPECIALIST_ROLES = [
  'architect',
  'product-manager',
  'prompt-engineer',
  'researcher',
  'triage',
  'reviewer',
  'verifier',
  'uiux-engineer',
] as const;

const ENTRY_POINT_BY_TEAM = { duo: 'planner', solo: 'solo', trio: 'coordinator' } as const;

type HandoffPair = ReturnType<typeof listHandoffTemplatePairs>[number];

function renderReport(pair: HandoffPair): string {
  const template = renderHandoffTemplate(pair, {
    chatroomId: 'test-chatroom-id',
  });
  if (!template) throw new Error(`no template for ${pair.teamId}:${pair.fromRole}->${pair.toRole}`);
  return template;
}

describe('specialist report templates publish their document', () => {
  const reportPairs = (['trio', 'duo', 'solo'] as const).flatMap((teamId) =>
    listHandoffTemplatePairs(teamId).filter(
      (pair) =>
        pair.toRole === ENTRY_POINT_BY_TEAM[teamId] &&
        (SPECIALIST_ROLES as readonly string[]).includes(pair.fromRole)
    )
  );

  test('the specialist report templates are discovered for every team that has them', () => {
    expect(reportPairs.length).toBeGreaterThan(0);
    expect(new Set(reportPairs.map((pair) => pair.fromRole))).toContain('architect');
    expect(new Set(reportPairs.map((pair) => pair.fromRole))).toContain('product-manager');
  });

  test.each(reportPairs.map((pair) => [`${pair.teamId} ${pair.fromRole}`, pair] as const))(
    '%s publishes with its own kind and hands back a document id list',
    (_label, pair) => {
      const body = renderReport(pair);
      const kind = defaultDocumentKindForRole(pair.fromRole);

      expect(body).toContain('chatroom document publish');
      expect(body).toContain(`--kind ${kind}`);
      expect(body).toContain('## Document ids');
      expect(body).toContain('## Escalation items');
      expect(body).not.toContain('Instructions after the body');
    }
  );

  test('architect and prompt-engineer reports cite coding standards audits', () => {
    for (const role of ['architect', 'prompt-engineer']) {
      const pair = reportPairs.find((candidate) => candidate.fromRole === role)!;
      const report = renderReport(pair);
      expect(report).toContain('## Coding standards audit');
      expect(report).toContain('Cite the applicable `coding-standards-audit` document');
    }
  });

  test('the product-manager report is a PRD with numbered requirements and no user stories', () => {
    const pair = reportPairs.find((candidate) => candidate.fromRole === 'product-manager')!;
    const body = renderReport(pair);

    expect(body).toContain('--kind prd');
    expect(body).toContain('### R1 — ');
    expect(body).not.toContain('## User stories');
    expect(body).not.toContain('plans');
  });

  test('only the architect report asks for a plan; the product manager never does', () => {
    const architect = reportPairs.find((candidate) => candidate.fromRole === 'architect')!;
    const productManager = reportPairs.find(
      (candidate) => candidate.fromRole === 'product-manager'
    )!;

    expect(renderReport(architect)).toContain('chatroom plan publish');
    expect(renderReport(productManager)).not.toContain('chatroom plan');
    expect(renderReport(productManager)).not.toContain('Plan: required');
  });
});
