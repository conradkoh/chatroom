/**
 * document view-template — Unit Tests
 *
 * The command is unauthenticated. A fake CliTemplateBackend returns the
 * canonical text for the parity matrix, and a rejecting backend proves the
 * bundled fallback. The PRD skeleton is asserted as a literal and must also
 * pass the backend PRD parser, so the printed template is publishable as-is.
 */

import { viewDocumentTemplate } from '@workspace/backend/prompts/cli/document/view-template.js';
import {
  describeDocumentAuthors,
  DOCUMENT_READ_KINDS,
} from '@workspace/backend/src/domain/entities/document.js';
import { parsePrd } from '@workspace/backend/src/domain/prd/parse-prd.js';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { printDocumentViewTemplate } from './view-template.js';
import type { CliTemplateBackend } from '../../infrastructure/templates/index.js';
import { printGroundingViewTemplate } from '../grounding/view-template.js';
import { printPlanViewTemplate } from '../plan/view-template.js';

let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

const contract = { contractVersion: 1 } as const;

function backendReturning(text: string): CliTemplateBackend {
  return { fetchTemplate: async () => ({ ...contract, status: 'ok', text }) };
}

const offlineBackend: CliTemplateBackend = {
  fetchTemplate: async () => {
    throw new Error('connect ECONNREFUSED');
  },
};

/** Canonical text for a kind, as the bundled renderer produces it. */
function canonical(kind: string): string {
  return viewDocumentTemplate(kind)?.text ?? '';
}

beforeEach(() => {
  delete process.env.CHATROOM_TEMPLATE_SOURCE;
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function stdout(): string {
  return logSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
}

function stderr(): string {
  return errorSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
}

async function capture(run: () => Promise<unknown>): Promise<string> {
  logSpy.mockClear();
  await run();
  return stdout();
}

const PRD_SKELETON = [
  '# PRD: <title>',
  '',
  '## Summary',
  '',
  '- <the product outcome, in one paragraph>',
  '',
  '## Problem statement',
  '',
  '- <the problem this solves>',
  '',
  '## Requirements',
  '',
  '### R1 — <requirement title>',
  '',
  '- <what the requirement asks for, in observable terms>',
  '',
  '## In scope',
  '',
  '- <what this document covers>',
  '',
  '## Out of scope',
  '',
  '- None observed.',
  '',
  '## Consistency with existing functionality',
  '',
  '- <how this fits the existing product>',
  '',
  '## UI and UX review',
  '',
  '- No UI surface: no uiux-engineer design needed.',
  '',
  '## Product decisions made',
  '',
  '- <decisions already made>',
  '',
  '## Open questions for the user',
  '',
  '- None observed.',
].join('\n');

describe('printDocumentViewTemplate', () => {
  test('prints the PRD skeleton exactly, and the skeleton parses as a PRD', async () => {
    const ok = await printDocumentViewTemplate('prd', {
      backend: backendReturning(canonical('prd')),
    });

    expect(ok).toBe(true);
    expect(stdout()).toBe(PRD_SKELETON);
    expect(parsePrd(stdout()).ok).toBe(true);
  });

  test('prints the backend text when it differs from the bundled copy', async () => {
    const ok = await printDocumentViewTemplate('prd', {
      backend: backendReturning('# backend PRD template\n'),
    });

    expect(ok).toBe(true);
    expect(stdout()).toBe('# backend PRD template\n');
  });

  test('prints the coding standards audit skeleton through the CLI command', async () => {
    const ok = await printDocumentViewTemplate('coding-standards-audit', {
      backend: backendReturning(canonical('coding-standards-audit')),
    });

    expect(ok).toBe(true);
    expect(stdout().split('\n')[0]).toBe('# Coding standards audit: <title>');
    expect(
      stdout()
        .split('\n')
        .filter((line) => line.startsWith('## '))
    ).toEqual([
      '## Scope and assumptions',
      '## Requirements and evidence',
      '## Verification actually run',
      '## Decisions and tradeoffs',
      '## Deviations',
      '## Tech debt',
      '## Unverified',
    ]);
  });

  test('prints the owner roles and the three command lines for a non-PRD kind', async () => {
    const ok = await printDocumentViewTemplate('design', {
      backend: backendReturning(canonical('design')),
    });

    expect(ok).toBe(true);
    const output = stdout();
    expect(output).toContain('Document kind: design');
    expect(output).toContain('Owner roles: architect, prompt-engineer');
    expect(output).toContain(
      'Publish: chatroom document publish --kind design --from-file <path|->'
    );
    expect(output).toContain(
      'Revise: chatroom document revise --document-id <id> --from-file <path|->'
    );
    expect(output).toContain('Read: chatroom document read --document-id <id>');
  });

  test('prints the exact five-line guidance for every guidance kind', async () => {
    for (const kind of ['design', 'ux-design', 'research', 'review', 'note'] as const) {
      const expected = [
        `Document kind: ${kind}`,
        `Owner roles: ${describeDocumentAuthors(kind)}`,
        `Publish: chatroom document publish --kind ${kind} --from-file <path|->`,
        `Revise: chatroom document revise --document-id <id> --from-file <path|->`,
        `Read: chatroom document read --document-id <id>`,
      ].join('\n');

      const output = await capture(() =>
        printDocumentViewTemplate(kind, { backend: backendReturning(canonical(kind)) })
      );
      expect(output, kind).toBe(expected);
    }

    const output = await capture(() =>
      printDocumentViewTemplate('note', { backend: backendReturning(canonical('note')) })
    );
    expect(output).toContain('Owner roles: any agent role');
  });

  test('normalizes the kind', async () => {
    const output = await capture(() =>
      printDocumentViewTemplate('  Prd ', { backend: backendReturning(canonical('prd')) })
    );

    expect(output).toBe(PRD_SKELETON);
  });

  test('rejects plan and grounding, which are message types, not publishable kinds', async () => {
    for (const kind of ['plan', 'grounding']) {
      logSpy.mockClear();
      errorSpy.mockClear();
      const ok = await printDocumentViewTemplate(kind, { backend: offlineBackend });

      expect(ok, kind).toBe(false);
      expect(stderr(), kind).toContain('INVALID_DOCUMENT_KIND');
      expect(stdout(), kind).toBe('');
      expect(stderr(), kind).not.toContain('Using the bundled template');
    }
  });

  test('rejects an unknown or prototype-named kind', async () => {
    for (const kind of ['widget', 'constructor']) {
      logSpy.mockClear();
      errorSpy.mockClear();
      const ok = await printDocumentViewTemplate(kind, { backend: offlineBackend });

      expect(ok, kind).toBe(false);
      expect(stderr(), kind).toContain('INVALID_DOCUMENT_KIND');
      expect(stdout(), kind).toBe('');
    }
  });

  test('falls back to the bundled text and warns when the backend is unreachable', async () => {
    logSpy.mockClear();
    errorSpy.mockClear();
    const ok = await printDocumentViewTemplate('prd', { backend: offlineBackend });

    expect(ok).toBe(true);
    expect(stdout()).toBe(PRD_SKELETON);
    expect(stderr()).toContain('Using the bundled template');
  });

  test('prints the backend message and returns false for an invalid response', async () => {
    logSpy.mockClear();
    errorSpy.mockClear();
    const ok = await printDocumentViewTemplate('prd', {
      backend: {
        fetchTemplate: async () => ({
          ...contract,
          status: 'invalid',
          code: 'INVALID_KIND',
          message: 'Backend refused: unsupported kind.',
        }),
      },
    });

    expect(ok).toBe(false);
    expect(stdout()).toBe('');
    expect(stderr()).toContain('Backend refused: unsupported kind.');
    expect(stderr()).not.toContain('Using the bundled template');
  });

  test('CHATROOM_TEMPLATE_SOURCE=bundled skips the backend and prints the bundled text', async () => {
    process.env.CHATROOM_TEMPLATE_SOURCE = 'bundled';
    const fetchTemplate = vi.fn(async () => ({
      contractVersion: 1 as const,
      status: 'none' as const,
    }));

    const ok = await printDocumentViewTemplate('prd', { backend: { fetchTemplate } });

    expect(ok).toBe(true);
    expect(stdout()).toBe(PRD_SKELETON);
    expect(fetchTemplate).not.toHaveBeenCalled();
    expect(stderr()).toBe('');
  });

  test('matches the canonical renderer for all eight readable kinds (CLI ↔ webapp parity)', async () => {
    for (const kind of DOCUMENT_READ_KINDS) {
      const expected = viewDocumentTemplate(kind)?.text ?? '';
      expect(expected, kind).toBeTruthy();
      const backend = backendReturning(expected);
      const printed =
        kind === 'plan'
          ? await capture(() => printPlanViewTemplate({ backend }))
          : kind === 'grounding'
            ? await capture(() => printGroundingViewTemplate({ backend }))
            : await capture(() => printDocumentViewTemplate(kind, { backend }));
      expect(printed, kind).toBe(expected);
    }
  });
});
