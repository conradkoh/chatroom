import { describe, expect, test } from 'vitest';

import { viewDocumentTemplate } from './view-template';
import {
  describeDocumentAuthors,
  DOCUMENT_READ_KINDS,
  type DocumentReadKind,
} from '../../../src/domain/entities/document';
import { parsePrd } from '../../../src/domain/prd/parse-prd';
import {
  PRD_NO_UI_TOKEN,
  PRD_NONE_TOKEN,
  PRD_SECTION_NAMES,
  PRD_SECTION_ORDER,
} from '../../../src/domain/prd/prd-template-spec';
import { viewGroundingTemplate } from '../grounding/view-template';
import { viewPlanTemplate } from '../plan/view-template';

const LOCAL_CLI = 'CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom';

const EXPECTED_SHAPE: Record<DocumentReadKind, 'skeleton' | 'guidance'> = {
  prd: 'skeleton',
  'coding-standards-audit': 'skeleton',
  plan: 'skeleton',
  grounding: 'skeleton',
  design: 'guidance',
  'ux-design': 'guidance',
  research: 'guidance',
  review: 'guidance',
  note: 'guidance',
};

describe('viewDocumentTemplate', () => {
  test('every readable kind returns a payload with its own kind, non-blank text and the canonical shape', () => {
    for (const kind of DOCUMENT_READ_KINDS) {
      const result = viewDocumentTemplate(kind);

      expect(result, kind).not.toBeNull();
      expect(result?.kind, kind).toBe(kind);
      expect(result?.text.trim().length, kind).toBeGreaterThan(0);
      expect(result?.shape, kind).toBe(EXPECTED_SHAPE[kind]);
    }
  });

  test('the prd skeleton keeps the canonical section order, the R1 example and the policy tokens', () => {
    const text = viewDocumentTemplate('prd')?.text ?? '';
    const headings = text.split('\n').filter((line) => line.startsWith('## '));

    expect(headings).toEqual(PRD_SECTION_ORDER.map((name) => `## ${PRD_SECTION_NAMES[name]}`));
    expect(text).toContain('# PRD: <title>');
    expect(text).toContain('### R1 — <requirement title>');
    expect(text).toContain(`- ${PRD_NONE_TOKEN}`);
    expect(text).toContain(`- ${PRD_NO_UI_TOKEN}`);
    expect(parsePrd(text).ok).toBe(true);
  });

  test('coding standards audit has the canonical heading and section order', () => {
    const text = viewDocumentTemplate('coding-standards-audit')?.text ?? '';

    expect(text.split('\n')[0]).toBe('# Coding standards audit: <title>');
    expect(text).toContain('evidence');
    expect(text).toContain('Verification actually run');
    expect(text).toContain('Deviations');
    expect(text).toContain('Tech debt');
    expect(text).toContain('Unverified');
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

  test('plan shows the complete existing plan output', () => {
    const text = viewDocumentTemplate('plan')?.text;

    expect(text).toBe(viewPlanTemplate({ nativeIntegration: true }));
    expect(text).toContain('```markdown');
    expect(text).toContain('## Phases');
    expect(text).toContain('chatroom plan read');
  });

  test('grounding shows the complete existing grounding output', () => {
    const text = viewDocumentTemplate('grounding')?.text;

    expect(text).toBe(viewGroundingTemplate());
    expect(text).toContain('```mermaid');
    expect(text).toContain('<A>->><B>');
    expect(text).toContain('Rules for this document:');
  });

  test('guidance kinds print the five-line authoring contract', () => {
    for (const kind of ['design', 'ux-design', 'research', 'review', 'note'] as const) {
      const expected = [
        `Document kind: ${kind}`,
        `Owner roles: ${describeDocumentAuthors(kind)}`,
        `Publish: chatroom document publish --kind ${kind} --from-file <path|->`,
        `Revise: chatroom document revise --document-id <id> --from-file <path|->`,
        `Read: chatroom document read --document-id <id>`,
      ].join('\n');

      expect(viewDocumentTemplate(kind)?.text, kind).toBe(expected);
    }

    expect(viewDocumentTemplate('note', { cli: LOCAL_CLI })?.text).toContain(
      'Publish: CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom document publish --kind note --from-file <path|->'
    );
  });

  test('an unknown, empty or prototype-named kind has no template', () => {
    for (const kind of ['', 'PRD', 'widget', 'constructor', 'toString']) {
      expect(viewDocumentTemplate(kind), kind).toBeNull();
    }
  });

  test('no document, session, room or version value is interpolated', () => {
    for (const kind of DOCUMENT_READ_KINDS) {
      const text = viewDocumentTemplate(kind)?.text ?? '';

      expect(text, kind).not.toMatch(/\broom-?\d/);
      expect(text, kind).not.toContain('undefined');
      expect(text, kind).not.toMatch(/<[a-z-]+>@\d/);
    }
  });
});
