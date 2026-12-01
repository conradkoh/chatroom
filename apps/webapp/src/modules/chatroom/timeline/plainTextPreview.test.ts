import { describe, expect, it } from 'vitest';

import { getPlainTextPreviewText } from './plainTextPreview';

/** Two reviews: the same verdict line, different early findings (the reporter's ambiguity). */
const REVIEW_PASS = [
  '## Verdict',
  '',
  'PASS — 2 findings.',
  '',
  '## Findings',
  '',
  '- The preview budget is per returned batch.',
].join('\n');
const REVIEW_FAIL = REVIEW_PASS.replace(
  '- The preview budget is per returned batch.',
  '- The title keeps a code chip inside the body H1.'
);

describe('getPlainTextPreviewText', () => {
  it('omits heading lines so two same-verdict reviews differ by their findings', () => {
    const pass = getPlainTextPreviewText(REVIEW_PASS, { omitHeadings: true });
    const fail = getPlainTextPreviewText(REVIEW_FAIL, { omitHeadings: true });

    expect(pass).toBe('PASS — 2 findings. The preview budget is per returned batch.');
    expect(fail).toBe('PASS — 2 findings. The title keeps a code chip inside the body H1.');
    expect(pass).not.toBe(fail);

    for (const preview of [pass, fail]) {
      expect(preview).not.toContain('Verdict');
      expect(preview).not.toContain('Findings');
      expect(preview).not.toContain('#');
    }
  });

  it('keeps heading text when omitHeadings is not set (the handoff behaviour)', () => {
    expect(getPlainTextPreviewText(REVIEW_PASS)).toBe('Verdict PASS — 2 findings.');
    expect(getPlainTextPreviewText('# Release notes\n\nBody line one.\n\nBody line two.')).toBe(
      'Release notes Body line one.'
    );
  });

  it('omits a leading H1 and later H2 headings when asked', () => {
    expect(
      getPlainTextPreviewText('# Release notes\n\nBody line one.\n\nBody line two.', {
        omitHeadings: true,
      })
    ).toBe('Body line one. Body line two.');
  });

  it('ignores a fake heading inside a fenced block', () => {
    const content = ['```md', '## Inside a fence', '```', '', 'Real prose.'].join('\n');
    expect(getPlainTextPreviewText(content, { omitHeadings: true })).toBe('Real prose.');
  });

  it('returns an empty string for blank content and for heading-only content', () => {
    expect(getPlainTextPreviewText('   \n\n  ', { omitHeadings: true })).toBe('');
    expect(getPlainTextPreviewText('## Verdict\n\n## Findings', { omitHeadings: true })).toBe('');
  });

  it('keeps the code-block placeholder when the only content is a fenced block', () => {
    expect(
      getPlainTextPreviewText('```json\n{ "summary": "payload" }\n```', { omitHeadings: true })
    ).toBe('(code block)');
  });

  it('reduces inline code, links and emphasis to plain text', () => {
    const content = '## Findings\n\nUse `status` and [the docs](https://example.com/docs).';
    expect(getPlainTextPreviewText(content, { omitHeadings: true })).toBe(
      'Use status and the docs.'
    );
  });

  it('caps the preview at 240 code points with an ellipsis', () => {
    const preview = getPlainTextPreviewText(`## Verdict\n\n${'a'.repeat(300)}`, {
      omitHeadings: true,
    });
    expect(preview).toHaveLength(240);
    expect(preview.endsWith('…')).toBe(true);
  });

  it('truncates on code-point boundaries without splitting surrogate pairs', () => {
    const preview = getPlainTextPreviewText(`## Verdict\n\n${'a'.repeat(238)}😀${'b'.repeat(40)}`, {
      omitHeadings: true,
    });
    expect(preview).toContain('😀');
    expect(preview.endsWith('…')).toBe(true);
    expect(preview).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
    );
  });
});
