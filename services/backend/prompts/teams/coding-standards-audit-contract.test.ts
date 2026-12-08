import { describe, expect, test } from 'vitest';

import { collectCrossRoleAuditInput } from './cross-role-script-audit';
import { VERIFIER_VERDICT_RULE } from './verifier-handoff-templates';
import {
  DOCUMENT_AUTHORS,
  DOCUMENT_KINDS,
  isDocumentAuthor,
} from '../../src/domain/entities/document';
import { viewDocumentTemplate } from '../cli/document/view-template';
import { listHandoffTemplatePairs, renderHandoffTemplate } from '../cli/handoff-templates';
import { getVerifierGuidance } from '../cli/roles/verifier';

/** Every preset team whose role prompts and handoff templates render. */
const PRESET_TEAMS = ['duo', 'solo', 'trio', 'trio-v2'] as const;

const FORMER_AUTHOR_ROLES = [
  'architect',
  'prompt-engineer',
  'planner',
  'prime',
  'specifier',
  'builder',
  'refine',
  'solo',
  'reviewer',
  'coordinator',
  'user',
] as const;

function renderPair(
  teamId: (typeof PRESET_TEAMS)[number],
  fromRole: string,
  toRole: string
): string | null {
  return renderHandoffTemplate({ teamId, fromRole, toRole }, { chatroomId: 'audit-test' }) ?? null;
}

function allTemplates(): readonly { label: string; text: string }[] {
  return PRESET_TEAMS.flatMap((teamId) =>
    listHandoffTemplatePairs(teamId).flatMap((pair) => {
      const text = renderPair(teamId, pair.fromRole, pair.toRole);
      return text === null ? [] : [{ label: `${teamId}: ${pair.fromRole} → ${pair.toRole}`, text }];
    })
  );
}

describe('coding standards audit single-author contract', () => {
  test('only the verifier may publish a coding standards audit', () => {
    expect(DOCUMENT_AUTHORS['coding-standards-audit']).toEqual(['verifier']);
    expect(DOCUMENT_KINDS).toContain('coding-standards-audit');
    expect(isDocumentAuthor('coding-standards-audit', 'verifier')).toBe(true);

    for (const role of FORMER_AUTHOR_ROLES) {
      expect(isDocumentAuthor('coding-standards-audit', role), role).toBe(false);
    }
  });

  test('no non-verifier rendered role prompt asks for an audit document', () => {
    const prompts = collectCrossRoleAuditInput().rolePrompts;
    expect(new Set(prompts.map((prompt) => prompt.teamId))).toEqual(new Set(PRESET_TEAMS));

    for (const prompt of prompts) {
      if (prompt.role === 'verifier') continue;
      expect(prompt.text, `${prompt.teamId}: ${prompt.role}`).not.toContain(
        '`coding-standards-audit` document'
      );
    }
  });

  test('the verifier prompt publishes one audit per verification round', () => {
    const guidance = getVerifierGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expect(guidance).toContain('4b. Coding standards audit.');
    expect(guidance).toContain(
      'Publish one `coding-standards-audit` document per verification round'
    );
    expect(guidance).toContain('--kind coding-standards-audit');
    expect(guidance).toContain('## Coding standards conformance');
    expect(guidance).not.toContain('A revised audit needs a fresh citation');
    expect(guidance).not.toContain('missing, stale, or revised');
  });

  test('the verifier publishes the audit only when the request names code', () => {
    const guidance = getVerifierGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });
    const auditStep = guidance.slice(
      guidance.indexOf('8. Publish this as your `coding-standards-audit`'),
      guidance.indexOf('9. Publish this as your `review`')
    );

    expect(auditStep).toContain(
      'Publish it only when the request names the `code` deliverable type.'
    );
    expect(auditStep).not.toContain('Publish it even when the request did not name one.');
  });

  test('the prompt and every verdict template share one verdict rule', () => {
    const guidance = getVerifierGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });
    expect(guidance).toContain(VERIFIER_VERDICT_RULE);

    const verdicts = allTemplates().filter((template) => template.label.includes('verifier → '));
    expect(verdicts.length).toBeGreaterThan(0);
    for (const verdict of verdicts) {
      expect(verdict.text, verdict.label).toContain(VERIFIER_VERDICT_RULE);
    }
  });

  test('no rendered handoff template carries the audit section', () => {
    for (const template of allTemplates()) {
      expect(template.text, template.label).not.toContain('## Coding standards audit');
    }
  });

  test('every verifier request carries delivery reports and no audit section', () => {
    const requests = allTemplates().filter((template) => template.label.includes('→ verifier'));
    expect(requests.length).toBeGreaterThan(0);

    for (const request of requests) {
      expect(request.text, request.label).toContain('## Delivery reports');
      expect(request.text, request.label).not.toContain('## Coding standards audit');
    }
  });

  test('the verdict rolls conformance up against the verifier audit', () => {
    const verdicts = allTemplates().filter((template) => template.label.includes('verifier → '));
    expect(verdicts.length).toBeGreaterThan(0);

    for (const verdict of verdicts) {
      expect(verdict.text, verdict.label).toContain('## Coding standards conformance');
      expect(verdict.text, verdict.label).toContain('`coding-standards-audit`');
      expect(verdict.text, verdict.label).toContain('Not Applicable.');
      expect(verdict.text, verdict.label).toContain(
        'the requirement ids that are unmet or unverified, or `None observed.` when all are met'
      );
      expect(verdict.text, verdict.label).not.toContain('missing —');
      expect(verdict.text, verdict.label).not.toContain('stale —');
      expect(verdict.text, verdict.label).not.toContain('revised —');
    }
  });

  test('template renderer returns the seven audit sections in order', () => {
    const text = viewDocumentTemplate('coding-standards-audit')?.text ?? '';
    expect(text.split('\n')[0]).toBe('# Coding standards audit: <title>');
    expect(text.split('\n').filter((line) => line.startsWith('## '))).toEqual([
      '## Scope and assumptions',
      '## Requirements and evidence',
      '## Verification actually run',
      '## Decisions and tradeoffs',
      '## Deviations',
      '## Tech debt',
      '## Unverified',
    ]);
  });
});
