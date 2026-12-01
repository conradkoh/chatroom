import { describe, expect, it } from 'vitest';

import { flattenLeadingHeading } from './documentTitleMarkdown';

const BACKTICK_TITLE = '# Trio coordinator handoff budget to `specifier`';

describe('flattenLeadingHeading', () => {
  it('flattens a backtick-quoted word in the leading H1', () => {
    expect(flattenLeadingHeading(BACKTICK_TITLE)).toBe(
      '# Trio coordinator handoff budget to specifier'
    );
  });

  it('flattens emphasis, strong, links, images, strikethrough and raw HTML', () => {
    expect(
      flattenLeadingHeading('# **Bold** *em* [text](https://x) ![alt](y) ~~gone~~ <span>x</span>')
    ).toBe('# Bold em text alt gone x');
  });

  it('keeps identifiers and arithmetic intact', () => {
    expect(flattenLeadingHeading('# snake_case __init__ 2 * 3')).toBe(
      '# snake_case __init__ 2 * 3'
    );
  });

  it('flattens a code span holding a workspace path', () => {
    expect(flattenLeadingHeading('# Fix `apps/webapp/src/foo.ts`')).toBe(
      '# Fix apps/webapp/src/foo.ts'
    );
  });

  it('returns a leading heading with no inline markup byte-identical', () => {
    const plain = '# Release notes v3';
    expect(flattenLeadingHeading(plain)).toBe(plain);
  });

  it('rewrites only the leading H1 when a later H1 carries markup', () => {
    const content = '# Leading `one`\n\n## Section\n\n# Later `two`';
    expect(flattenLeadingHeading(content)).toBe('# Leading one\n\n## Section\n\n# Later `two`');
  });

  it('returns prose-first content unchanged', () => {
    const prose = 'Intro line.\n\n# Later `title`\n\nBody.';
    expect(flattenLeadingHeading(prose)).toBe(prose);
  });

  it('returns a document that starts at ## Verdict unchanged', () => {
    const verdict = '## Verdict\n\nPASS';
    expect(flattenLeadingHeading(verdict)).toBe(verdict);
  });

  it('returns an empty document unchanged', () => {
    expect(flattenLeadingHeading('')).toBe('');
  });

  it('flattens an H1 after a closed frontmatter block and keeps the block verbatim', () => {
    expect(flattenLeadingHeading('---\ntitle: x\n---\n# A `code` title')).toBe(
      '---\ntitle: x\n---\n# A code title'
    );
  });

  it('skips blank lines between a closed frontmatter block and the heading', () => {
    expect(flattenLeadingHeading('---\ntitle: x\n---\n\n\n# A `code` title')).toBe(
      '---\ntitle: x\n---\n\n\n# A code title'
    );
  });

  it('returns unclosed frontmatter unchanged', () => {
    const unclosed = '---\ntitle: x\n# A `code` title';
    expect(flattenLeadingHeading(unclosed)).toBe(unclosed);
  });

  it('returns a leading fence unchanged, including a fake heading inside it', () => {
    const fenced = '```markdown\n# A `code` title\n```';
    expect(flattenLeadingHeading(fenced)).toBe(fenced);
  });

  it('keeps the carriage return of a flattened heading in a CRLF document', () => {
    expect(flattenLeadingHeading('# A `code` title\r\n\r\nBody\r')).toBe(
      '# A code title\r\n\r\nBody\r'
    );
  });

  it('returns a document that is only blank lines unchanged', () => {
    expect(flattenLeadingHeading('\n\n')).toBe('\n\n');
  });
});
