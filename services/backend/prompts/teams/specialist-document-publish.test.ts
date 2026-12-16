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
  'uiux-engineer',
] as const;

const ENTRY_POINT_BY_TEAM = { duo: 'planner', solo: 'solo', trio: 'coordinator' } as const;

const INSTRUCTIONS_AFTER_BODY = 'Instructions after the body';

type HandoffPair = ReturnType<typeof listHandoffTemplatePairs>[number];

function countOf(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** The template lines outside every fenced code block. The agent copies a fenced
 *  block verbatim as the handoff body, so instructions inside it reach the recipient. */
function unfencedText(template: string): string {
  const lines: string[] = [];
  let fenced = false;
  for (const line of template.split('\n')) {
    if (line.startsWith('```')) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) lines.push(line);
  }
  return lines.join('\n');
}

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
      if (pair.fromRole === 'reviewer') {
        // The reviewer report is the specialist template that carries an
        // after-body block. Keep it whole and outside the fenced body.
        expect(countOf(body, INSTRUCTIONS_AFTER_BODY)).toBe(1);
        expect(countOf(unfencedText(body), INSTRUCTIONS_AFTER_BODY)).toBe(1);
      } else {
        expect(body).not.toContain(INSTRUCTIONS_AFTER_BODY);
      }
    }
  );

  test('no specialist report template carries a coding standards audit section', () => {
    for (const pair of reportPairs) {
      expect(renderReport(pair), `${pair.teamId}: ${pair.fromRole}`).not.toContain(
        '## Coding standards audit'
      );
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
