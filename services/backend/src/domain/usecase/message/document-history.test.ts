import { describe, expect, it } from 'vitest';

import {
  DOCUMENT_EXCERPT_MARKER,
  DOCUMENT_PREVIEW_MAX_CHARS,
  DOCUMENT_PREVIEW_MAX_CHARS_PER_SET,
  documentBlockModel,
  documentPreviewSource,
  excerptDocumentBody,
  planDocumentExcerpts,
  renderLinearDocumentBlock,
  renderXmlDocumentBlock,
  selectDocumentBodyCandidates,
  type DocumentBlockModel,
  type DocumentRenderContext,
} from './document-history';
import { documentReadCommand } from '../../../../prompts/cli/document/command';
import type { Message } from '../../entities/message';

const BASE: Message = {
  _id: 'd1',
  _creationTime: 0,
  senderRole: 'architect',
  type: 'document',
  content: '**Release notes** (design, version 2)\n\nCite as: doc_artifact_123@2',
  documentId: 'doc_artifact_123',
  documentGroupId: 'group-1',
  documentVersion: 2,
  documentKind: 'design',
  documentLabel: 'Release notes',
};

const CTX: DocumentRenderContext = { chatroomId: 'room-1', role: 'builder', cli: 'chatroom' };

describe('excerptDocumentBody', () => {
  it('returns a short body unchanged', () => {
    expect(excerptDocumentBody('short body')).toEqual({ text: 'short body', truncated: false });
  });

  it('leaves a body exactly at the cap unchanged', () => {
    expect(excerptDocumentBody('x'.repeat(2000))).toEqual({
      text: 'x'.repeat(2000),
      truncated: false,
    });
  });

  it('cuts at a paragraph boundary that clears the half-window floor', () => {
    expect(excerptDocumentBody('Alpha paragraph.\n\nBeta paragraph continues.', 24)).toEqual({
      text: `Alpha paragraph.${DOCUMENT_EXCERPT_MARKER}`,
      truncated: true,
    });
  });

  it('cuts at a heading boundary', () => {
    expect(excerptDocumentBody('# Alpha\nFirst line\nSecond line\n# Beta\nTail', 40)).toEqual({
      text: `# Alpha\nFirst line\nSecond line${DOCUMENT_EXCERPT_MARKER}`,
      truncated: true,
    });
  });

  it('hard-cuts when no boundary clears the floor', () => {
    expect(excerptDocumentBody('x'.repeat(50), 10)).toEqual({
      text: `${'x'.repeat(10)}${DOCUMENT_EXCERPT_MARKER}`,
      truncated: true,
    });
  });

  it('cuts a CRLF paragraph and trims the carriage return', () => {
    expect(excerptDocumentBody(`A${'\r\n\r\n'}B`, 2)).toEqual({
      text: `A${DOCUMENT_EXCERPT_MARKER}`,
      truncated: true,
    });
  });

  it('ignores a boundary that sits below the half-window floor', () => {
    const window = `aaaa\n\n${'x'.repeat(14)}`;
    expect(excerptDocumentBody(`${window}${'y'.repeat(40)}`, 20)).toEqual({
      text: `${window}${DOCUMENT_EXCERPT_MARKER}`,
      truncated: true,
    });
  });

  it('keeps the stored body as a prefix up to the marker', () => {
    const body = Array.from({ length: 200 }, (_, index) => `Paragraph ${index}.`).join('\n\n');
    const excerpt = excerptDocumentBody(body);
    expect(excerpt.truncated).toBe(true);
    expect(body.startsWith(excerpt.text.replace(DOCUMENT_EXCERPT_MARKER, ''))).toBe(true);
  });
});

describe('selectDocumentBodyCandidates', () => {
  const rows = Array.from({ length: 8 }, (_, index) => ({
    _id: `row-${index + 1}`,
    _creationTime: index + 1,
  }));

  it('returns the six newest rows, newest first', () => {
    expect(selectDocumentBodyCandidates(rows).map((row) => row._creationTime)).toEqual([
      8, 7, 6, 5, 4, 3,
    ]);
  });

  it('honours a smaller body cap', () => {
    expect(selectDocumentBodyCandidates(rows, 2).map((row) => row._creationTime)).toEqual([8, 7]);
  });

  it('orders rows with equal creation time deterministically', () => {
    const tied = [
      { _id: 'row-b', _creationTime: 5 },
      { _id: 'row-a', _creationTime: 5 },
    ];
    expect(selectDocumentBodyCandidates(tied).map((row) => row._id)).toEqual(['row-b', 'row-a']);
    expect(selectDocumentBodyCandidates([...tied].reverse()).map((row) => row._id)).toEqual([
      'row-b',
      'row-a',
    ]);
  });
});

describe('planDocumentExcerpts', () => {
  it('renders six bodies and omits the seventh at the default caps', () => {
    const candidates = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((letter, index) => ({
      key: `key-${index}`,
      body: letter.repeat(2001),
    }));
    const planned = planDocumentExcerpts(candidates);
    for (let index = 0; index < 6; index += 1) {
      expect(planned.get(`key-${index}`)).toEqual({
        text: `${candidates[index].body.slice(0, 2000)}${DOCUMENT_EXCERPT_MARKER}`,
        truncated: true,
      });
    }
    expect(planned.get('key-6')).toBe('omitted');
  });

  it('cuts the last body by the remaining set budget', () => {
    const candidates = ['a', 'b', 'c'].map((letter, index) => ({
      key: `key-${index}`,
      body: letter.repeat(2000),
    }));
    const planned = planDocumentExcerpts(candidates, 5000);
    expect(planned.get('key-0')).toEqual({ text: 'a'.repeat(2000), truncated: false });
    expect(planned.get('key-1')).toEqual({ text: 'b'.repeat(2000), truncated: false });
    expect(planned.get('key-2')).toEqual({
      text: `${'c'.repeat(1000)}${DOCUMENT_EXCERPT_MARKER}`,
      truncated: true,
    });
  });

  it('omits every body when the set budget is zero', () => {
    const planned = planDocumentExcerpts([{ key: 'key-0', body: 'body' }], 0);
    expect(planned.get('key-0')).toBe('omitted');
  });

  it('omits an all-whitespace body', () => {
    const planned = planDocumentExcerpts([{ key: 'key-0', body: '   \n\t\n' }]);
    expect(planned.get('key-0')).toBe('omitted');
  });

  it('is deterministic across repeated calls', () => {
    const candidates = [
      { key: 'key-0', body: 'a'.repeat(2001) },
      { key: 'key-1', body: 'b'.repeat(2001) },
    ];
    expect([...planDocumentExcerpts(candidates)]).toEqual([...planDocumentExcerpts(candidates)]);
  });
});

describe('documentBlockModel', () => {
  it('returns null for a non-document row', () => {
    expect(documentBlockModel({ ...BASE, type: 'message' })).toBeNull();
  });

  it('returns null when the caller did not ask for the body', () => {
    expect(documentBlockModel(BASE)).toBeNull();
  });

  it('returns null when the row has no document id', () => {
    const { documentId: _documentId, ...withoutId } = BASE;
    expect(
      documentBlockModel({
        ...withoutId,
        documentBody: {
          status: 'rendered',
          version: 2,
          currentVersion: 2,
          text: 'b',
          truncated: false,
        },
      })
    ).toBeNull();
  });

  it('models a rendered body with the pinned and current versions', () => {
    const model = documentBlockModel({
      ...BASE,
      documentBody: {
        status: 'rendered',
        version: 2,
        currentVersion: 3,
        text: '# Release notes',
        truncated: false,
      },
    });
    expect(model).toEqual({
      documentId: 'doc_artifact_123',
      citation: 'doc_artifact_123@2',
      kind: 'design',
      label: 'Release notes',
      author: 'architect',
      version: 2,
      currentVersion: 3,
      body: { status: 'rendered', text: '# Release notes', truncated: false },
    });
  });

  it('states no current version when the pinned row is latest', () => {
    const model = documentBlockModel({
      ...BASE,
      documentBody: {
        status: 'rendered',
        version: 2,
        currentVersion: 2,
        text: 'body',
        truncated: false,
      },
    });
    expect(model?.currentVersion).toBeNull();
  });

  it('takes the version from the body verdict when unavailable or not rendered', () => {
    const unavailable = documentBlockModel({
      ...BASE,
      documentBody: { status: 'unavailable', version: 4 },
    });
    expect(unavailable?.version).toBe(4);
    expect(unavailable?.currentVersion).toBeNull();
    expect(unavailable?.body).toEqual({ status: 'unavailable' });

    const notRendered = documentBlockModel({
      ...BASE,
      documentBody: { status: 'not-rendered', version: 5 },
    });
    expect(notRendered?.version).toBe(5);
    expect(notRendered?.currentVersion).toBeNull();
    expect(notRendered?.body).toEqual({ status: 'not-rendered' });
  });
});

describe('document blocks', () => {
  const renderedModel: DocumentBlockModel = {
    documentId: 'doc_artifact_123',
    citation: 'doc_artifact_123@2',
    kind: 'design',
    label: 'Release notes',
    author: 'architect',
    version: 2,
    currentVersion: 3,
    body: { status: 'rendered', text: 'Body line one\nBody line two', truncated: false },
  };

  it('renders the linear block after the stored content', () => {
    expect(renderLinearDocumentBlock(renderedModel, CTX)).toBe(
      [
        '[document doc_artifact_123@2]',
        'Kind: design',
        'Label: Release notes',
        'Author: architect',
        'Version: 2 (current version: 3)',
        'Read: chatroom document read --chatroom-id="room-1" --role="builder" --document-id "doc_artifact_123"',
        'Body:',
        '',
        'Body line one',
        'Body line two',
        '[/document]',
      ].join('\n')
    );
  });

  it('renders the context-xml block with the same field values', () => {
    const lines = renderXmlDocumentBlock(renderedModel, CTX, '   ');
    expect(lines.join('\n')).toBe(
      [
        '   <document document-id="doc_artifact_123" status="rendered">',
        '      <citation>doc_artifact_123@2</citation>',
        '      <kind>design</kind>',
        '      <label>Release notes</label>',
        '      <author>architect</author>',
        '      <version>2</version>',
        '      <current-version>3</current-version>',
        '      <body truncated="false">',
        'Body line one',
        'Body line two',
        '      </body>',
        '      <read-command>chatroom document read --chatroom-id="room-1" --role="builder" --document-id "doc_artifact_123"</read-command>',
        '   </document>',
      ].join('\n')
    );
  });

  it('emits the read command as the shared formatter prints it', () => {
    const command = documentReadCommand({
      cli: 'chatroom',
      chatroomId: 'room-1',
      role: 'builder',
      documentId: 'doc_artifact_123',
      expectVersion: null,
    });
    expect(renderLinearDocumentBlock(renderedModel, CTX)).toContain(`Read: ${command}`);
  });

  it('keeps the linear body raw and escapes the XML body', () => {
    const model: DocumentBlockModel = {
      ...renderedModel,
      body: { status: 'rendered', text: 'A < B & C', truncated: false },
    };
    expect(renderLinearDocumentBlock(model, CTX)).toContain('A < B & C');
    expect(renderXmlDocumentBlock(model, CTX, '   ').join('\n')).toContain('A &lt; B &amp; C');
  });

  it('lists the documents when the pinned one is unavailable', () => {
    const model: DocumentBlockModel = {
      ...renderedModel,
      body: { status: 'unavailable' },
    };
    const linear = renderLinearDocumentBlock(model, CTX);
    expect(linear).toContain(
      'List: chatroom document list --chatroom-id="room-1" --role="builder"'
    );
    expect(linear).toContain('Body: unavailable');
    expect(linear).not.toContain('Read:');

    const xml = renderXmlDocumentBlock(model, CTX, '   ').join('\n');
    expect(xml).toContain('status="unavailable"');
    expect(xml).toContain('<note>Document unavailable in this room.</note>');
    expect(xml).toContain('<list-command>');
  });

  it('keeps the read command when the body was not rendered', () => {
    const model: DocumentBlockModel = {
      ...renderedModel,
      body: { status: 'not-rendered' },
    };
    const linear = renderLinearDocumentBlock(model, CTX);
    expect(linear).toContain('Read: chatroom document read');
    expect(linear).toContain('Body: not rendered: history document budget');

    const xml = renderXmlDocumentBlock(model, CTX, '   ').join('\n');
    expect(xml).toContain('status="not-rendered"');
    expect(xml).toContain(
      '<note>Body not rendered: the history document budget was exhausted on newer documents.</note>'
    );
    expect(xml).toContain('<read-command>');
  });

  it('round-trips a fenced code block in the linear body', () => {
    const fence = '```ts';
    const model: DocumentBlockModel = {
      ...renderedModel,
      body: { status: 'rendered', text: `${fence}\nconst x = 1;\n\`\`\``, truncated: false },
    };
    expect(renderLinearDocumentBlock(model, CTX).split('\n')).toContain(fence);
  });
});

describe('documentPreviewSource', () => {
  it('drops one leading H1 and the blank lines that follow', () => {
    expect(documentPreviewSource('# Title\n\nFirst paragraph.\nSecond line.')).toBe(
      'First paragraph.\nSecond line.'
    );
  });

  it('drops one leading H1 even without a blank line after it', () => {
    expect(documentPreviewSource('# Title\nProse straight after the heading.')).toBe(
      'Prose straight after the heading.'
    );
  });

  it('keeps a leading H2 and the rest of the source', () => {
    expect(documentPreviewSource('## Verdict\n\nPASS — two findings.')).toBe(
      '## Verdict\n\nPASS — two findings.'
    );
  });

  it('keeps prose-only source unchanged', () => {
    expect(documentPreviewSource('Passage text only.')).toBe('Passage text only.');
  });

  it('drops blank prefix lines before the heading', () => {
    expect(documentPreviewSource('\n\n# Title\n\nProse.')).toBe('Prose.');
  });

  it('preserves CRLF after the heading', () => {
    expect(documentPreviewSource('# Title\r\n\r\nProse.\r\n')).toBe('Prose.\r\n');
  });

  it('drops a closed initial frontmatter block', () => {
    expect(documentPreviewSource('---\ntitle: x\n---\n\n# Title\n\nProse.')).toBe('Prose.');
  });

  it('keeps an unclosed frontmatter block', () => {
    const input = '---\ntitle: x\n\n# Title\n\nProse.';
    expect(documentPreviewSource(input)).toBe(input);
  });

  it('does not treat a leading fence as a heading', () => {
    const input = '```\n# Not a title\n```\n\nProse.';
    expect(documentPreviewSource(input)).toBe(input);
  });

  it('returns empty source for a title-only document', () => {
    expect(documentPreviewSource('# Only a title\n')).toBe('');
  });

  it('returns empty source for empty input', () => {
    expect(documentPreviewSource('')).toBe('');
  });

  it('returns empty source for blank input', () => {
    expect(documentPreviewSource('\n\n   \n')).toBe('');
  });
});

describe('planDocumentExcerpts — preview caps', () => {
  it('caps every body at 240 and the set at 1,440 with the preview arguments', () => {
    expect(DOCUMENT_PREVIEW_MAX_CHARS).toBe(240);
    expect(DOCUMENT_PREVIEW_MAX_CHARS_PER_SET).toBe(1440);
    const candidates = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((letter, index) => ({
      key: `key-${index}`,
      body: letter.repeat(5000),
    }));
    const planned = planDocumentExcerpts(candidates, 1440, 240);
    for (let index = 0; index < 6; index += 1) {
      expect(planned.get(`key-${index}`)).toEqual({
        text: `${candidates[index]!.body.slice(0, 240)}${DOCUMENT_EXCERPT_MARKER}`,
        truncated: true,
      });
    }
    expect(planned.get('key-6')).toBe('omitted');
  });

  it('cuts the last preview by the remaining set budget', () => {
    const planned = planDocumentExcerpts(
      [
        { key: 'key-0', body: 'a'.repeat(5000) },
        { key: 'key-1', body: 'b'.repeat(5000) },
      ],
      300,
      240
    );
    expect(planned.get('key-0')).toEqual({
      text: `${'a'.repeat(240)}${DOCUMENT_EXCERPT_MARKER}`,
      truncated: true,
    });
    expect(planned.get('key-1')).toEqual({
      text: `${'b'.repeat(60)}${DOCUMENT_EXCERPT_MARKER}`,
      truncated: true,
    });
  });

  it('omits every preview when the set budget is zero', () => {
    const planned = planDocumentExcerpts([{ key: 'key-0', body: 'body' }], 0, 240);
    expect(planned.get('key-0')).toBe('omitted');
  });
});
