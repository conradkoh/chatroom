import { describe, expect, it } from 'vitest';

import {
  buildDocumentMessageContent,
  deriveDocumentLabel,
  documentMessageFields,
  resolveDocumentLabel,
} from './document-event';
import type { Id } from '../../../../convex/_generated/dataModel';

describe('deriveDocumentLabel', () => {
  it('takes the first unfenced H1', () => {
    expect(deriveDocumentLabel('# Release notes\n\nbody', 'design.md')).toBe('Release notes');
  });

  it('skips a leading YAML frontmatter block', () => {
    expect(deriveDocumentLabel('---\ntitle: ignored\n---\n\n# Release notes\n', 'design.md')).toBe(
      'Release notes'
    );
  });

  it('ignores an H1 inside a fenced code block', () => {
    const content = ['```md', '# Inside the fence', '```', '', '# Real title', '', 'body'].join(
      '\n'
    );
    expect(deriveDocumentLabel(content, 'design.md')).toBe('Real title');
  });

  it('closes a fence only on a run of the same character at least as long', () => {
    const content = ['~~~', '# fenced', '~~~', '# Unfenced title'].join('\n');
    expect(deriveDocumentLabel(content, 'design.md')).toBe('Unfenced title');
  });

  it('strips inline markdown from the heading', () => {
    expect(deriveDocumentLabel('# **Bold** `code`', 'design.md')).toBe('Bold code');
  });

  it('falls through to the next H1 when the first one strips to empty', () => {
    expect(deriveDocumentLabel('# **\n\n# Second title', 'design.md')).toBe('Second title');
  });

  it('truncates at a word boundary with an ellipsis', () => {
    const eightWords =
      'aaaaaaaaa bbbbbbbbb ccccccccc ddddddddd eeeeeeeee fffffffff ggggggggg hhhhhhhhh';
    const content = `# ${eightWords} iiiiiiiii`;
    expect(deriveDocumentLabel(content, 'design.md')).toBe(`${eightWords}…`);
  });

  it('hard-cuts a single long word at the budget', () => {
    const content = `# aaaaa ${'b'.repeat(90)}`;
    expect(deriveDocumentLabel(content, 'design.md')).toBe(`aaaaa ${'b'.repeat(74)}…`);
  });

  it('keeps a label that is exactly the budget', () => {
    const content = `# ${'a'.repeat(80)}`;
    expect(deriveDocumentLabel(content, 'design.md')).toBe('a'.repeat(80));
  });

  it.each([
    ['no heading at all', 'design.md', 'design'],
    ['body without a heading', 'path/to/review-notes.md', 'review-notes'],
    ['body without a heading', 'README', 'README'],
  ])('falls back to the filename stem (%s → %s)', (body, filename, expected) => {
    expect(deriveDocumentLabel(body, filename)).toBe(expected);
  });

  it('falls back to a stable title when neither the content nor the filename yields one', () => {
    expect(deriveDocumentLabel('', '')).toBe('Untitled document');
  });
});

describe('resolveDocumentLabel', () => {
  it('prefers a supplied description, whitespace-collapsed', () => {
    expect(
      resolveDocumentLabel({
        description: '  The   contract ',
        content: '# Other title\n',
        filename: 'design.md',
      })
    ).toBe('The contract');
  });

  it('does not strip markdown from a supplied description', () => {
    expect(
      resolveDocumentLabel({ description: '**Release** notes', content: '# Other\n', filename: '' })
    ).toBe('**Release** notes');
  });

  it('falls through to the H1 when the description is blank', () => {
    expect(
      resolveDocumentLabel({
        description: '   ',
        content: '# Release notes\n',
        filename: 'design.md',
      })
    ).toBe('Release notes');
  });

  it('truncates a supplied description at a word boundary with an ellipsis', () => {
    const eightWords =
      'aaaaaaaaa bbbbbbbbb ccccccccc ddddddddd eeeeeeeee fffffffff ggggggggg hhhhhhhhh';
    expect(
      resolveDocumentLabel({
        description: `${eightWords} iiiiiiiii`,
        content: '',
        filename: '',
      })
    ).toBe(`${eightWords}…`);
  });

  it('truncates a description and a heading identically', () => {
    const long = 'lorem ipsum dolor '.repeat(12).trim(); // 203 characters, no markdown
    const fromDescription = resolveDocumentLabel({
      description: long,
      content: '',
      filename: '',
    });
    const fromHeading = resolveDocumentLabel({ content: `# ${long}\n`, filename: '' });
    expect(fromDescription).toBe(fromHeading);
    expect(fromDescription.endsWith('…')).toBe(true);
    expect(fromDescription.length).toBeLessThanOrEqual(81);
  });

  it('falls back to the filename stem when there is no description and no H1', () => {
    expect(resolveDocumentLabel({ content: 'body only\n', filename: 'design.md' })).toBe('design');
  });

  it('uses the whole filename when it has no extension', () => {
    expect(resolveDocumentLabel({ content: 'body only\n', filename: 'notes' })).toBe('notes');
  });

  it('falls back to a stable title when nothing yields a label', () => {
    expect(resolveDocumentLabel({ content: '', filename: '' })).toBe('Untitled document');
  });
});

describe('buildDocumentMessageContent', () => {
  it('renders the label line and the citation and nothing else', () => {
    expect(
      buildDocumentMessageContent({
        documentId: 'doc123' as Id<'chatroom_artifacts'>,
        groupId: 'group-1',
        version: 2,
        kind: 'design',
        label: 'Release notes',
      })
    ).toBe('**Release notes** (design, version 2)\n\nCite as: doc123@2');
  });
});

describe('documentMessageFields', () => {
  it('returns the complete insert payload with the role normalised', () => {
    expect(
      documentMessageFields({
        chatroomId: 'room1' as Id<'chatroom_rooms'>,
        senderRole: 'Architect',
        kind: 'design',
        label: 'Release notes',
        documentId: 'doc123' as Id<'chatroom_artifacts'>,
        groupId: 'group-1',
        version: 1,
      })
    ).toEqual({
      chatroomId: 'room1',
      senderRole: 'architect',
      type: 'document',
      content: '**Release notes** (design, version 1)\n\nCite as: doc123@1',
      documentId: 'doc123',
      documentGroupId: 'group-1',
      documentVersion: 1,
      documentKind: 'design',
      documentLabel: 'Release notes',
    });
  });
});
