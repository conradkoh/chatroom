import { describe, expect, test } from 'vitest';

import { renderDeliveryAttachmentsBlock } from './render-delivery-attachments.js';

test('snippet XML matches task-read convention', () => {
  const lines = renderDeliveryAttachmentsBlock(
    {
      attachedSnippets: [
        {
          reference: 'attachment-reference-001',
          fileSource: './windsurfrules',
          selectedContent: '# Shadcn',
        },
      ],
    },
    { chatroomId: 'room', role: 'builder', cli: 'chatroom' }
  );
  const block = lines.join('\n');
  expect(block).toContain('<attachment type="snippet" reference="attachment-reference-001">');
  expect(block).toContain('file-source="./windsurfrules"');
  expect(block).toContain('# Shadcn');
  expect(block).toContain('<attachments>');
});

describe('codesketch attachment', () => {
  test('renders name, files count, paths and contents', () => {
    const block = renderDeliveryAttachmentsBlock(
      {
        attachedCodesketches: [
          {
            name: 'Auth redesign',
            files: [
              { path: 'src/auth/login.ts', content: 'export function login() {}' },
              { path: 'src/auth/session.ts', content: 'export const TTL = 60;' },
            ],
          },
        ],
      },
      { chatroomId: 'room', role: 'builder', cli: 'chatroom' }
    ).join('\n');
    expect(block).toContain('<attachment type="codesketch" name="Auth redesign" files="2">');
    expect(block).toContain('<file path="src/auth/login.ts">');
    expect(block).toContain('export function login() {}');
    expect(block).toContain('<file path="src/auth/session.ts">');
  });

  test('escapes attribute and content characters', () => {
    const block = renderDeliveryAttachmentsBlock(
      {
        attachedCodesketches: [
          {
            name: 'A & "B" <C>',
            files: [{ path: 'a&b.ts', content: 'x < y & z > w' }],
          },
        ],
      },
      { chatroomId: 'room', role: 'builder', cli: 'chatroom' }
    ).join('\n');
    expect(block).toContain('&amp;');
    expect(block).toContain('&lt;');
    expect(block).toContain('&gt;');
    expect(block).not.toContain('x < y');
  });

  test('renders after document', () => {
    const block = renderDeliveryAttachmentsBlock(
      {
        attachedDocuments: [
          { status: 'missing', _id: 'doc-1' },
        ],
        attachedCodesketches: [
          { name: 'S', files: [{ path: 'a.ts', content: 'hi' }] },
        ],
      },
      { chatroomId: 'room', role: 'builder', cli: 'chatroom' }
    ).join('\n');
    expect(block.indexOf('type="document"')).toBeGreaterThan(-1);
    expect(block.indexOf('type="codesketch"')).toBeGreaterThan(block.indexOf('type="document"'));
  });
});

test('returns empty array when no attachments', () => {
  expect(
    renderDeliveryAttachmentsBlock({}, { chatroomId: 'r', role: 'b', cli: 'chatroom' })
  ).toEqual([]);
});

describe('backlog attachment', () => {
  test('carries content only, with no hint element', () => {
    const lines = renderDeliveryAttachmentsBlock(
      {
        attachedBacklogItems: [{ _id: 'item-111', content: 'Add login page', status: 'pending' }],
      },
      { chatroomId: 'test-chatroom-456', role: 'planner', cli: 'chatroom' }
    );
    const block = lines.join('\n');
    const attachmentSection = block.slice(
      block.indexOf('<attachment'),
      block.indexOf('</attachment>')
    );
    expect(attachmentSection).toContain('<content>Add login page</content>');
    expect(attachmentSection).not.toContain('<hint');
    expect(attachmentSection).not.toMatch(/work on|act on/i);
  });

  test('includes backlog-item-id attribute and mark-for-review command', () => {
    const lines = renderDeliveryAttachmentsBlock(
      {
        attachedBacklogItems: [{ _id: 'item-111', content: 'Add login page', status: 'pending' }],
      },
      { chatroomId: 'test-chatroom-456', role: 'planner', cli: 'chatroom' }
    );
    const block = lines.join('\n');
    expect(block).toContain('type="backlog" backlog-item-id="item-111"');
    expect(block).toContain('<content>Add login page</content>');
    expect(block).not.toMatch(/\[PENDING\]|\[BACKLOG\]/);
    expect(block).toContain('mark-for-review');
    expect(block).toContain(
      'chatroom backlog mark-for-review --chatroom-id="test-chatroom-456" --role="planner" --backlog-item-id=item-111'
    );
  });

  test('escapes XML-special characters in backlog content', () => {
    const lines = renderDeliveryAttachmentsBlock(
      {
        attachedBacklogItems: [{ _id: 'item-111', content: 'foo & bar <baz>', status: 'pending' }],
      },
      { chatroomId: 'test-chatroom-456', role: 'planner', cli: 'chatroom' }
    );
    const block = lines.join('\n');
    expect(block).toContain('<content>foo &amp; bar &lt;baz&gt;</content>');
  });

  test('renders a how-to-progress interaction that states the completion condition', () => {
    const lines = renderDeliveryAttachmentsBlock(
      {
        attachedBacklogItems: [{ _id: 'item-111', content: 'Add login page', status: 'pending' }],
      },
      { chatroomId: 'test-chatroom-456', role: 'planner', cli: 'chatroom' }
    );
    const block = lines.join('\n');
    expect(block).toContain('<interactions>');
    expect(block).toContain('<interaction type="command">');
    expect(block).toContain('How to progress after the task is done');
    expect(block).toContain(
      'when the item is implemented, verified end-to-end, and the PR is raised for user review'
    );
    expect(block).toContain(
      'chatroom backlog mark-for-review --chatroom-id="test-chatroom-456" --role="planner" --backlog-item-id=item-111'
    );
    expect(block).not.toContain('When done:');
  });

  test('renders the skill-activation interaction after mark-for-review', () => {
    const lines = renderDeliveryAttachmentsBlock(
      {
        attachedBacklogItems: [{ _id: 'item-111', content: 'Add login page', status: 'pending' }],
      },
      { chatroomId: 'test-chatroom-456', role: 'planner', cli: 'chatroom' }
    );
    const block = lines.join('\n');
    const markForReviewIndex = block.indexOf('chatroom backlog mark-for-review');
    const activationIndex = block.indexOf(
      'How to find any other backlog action: activate the backlog skill for the full command reference and lifecycle rules: chatroom skill activate backlog --chatroom-id="test-chatroom-456" --role="planner"'
    );
    expect(activationIndex).toBeGreaterThan(-1);
    expect(markForReviewIndex).toBeGreaterThan(-1);
    expect(markForReviewIndex).toBeLessThan(activationIndex);
  });

  test('renders exactly two command interactions per backlog item', () => {
    const lines = renderDeliveryAttachmentsBlock(
      {
        attachedBacklogItems: [{ _id: 'item-111', content: 'Add login page', status: 'pending' }],
      },
      { chatroomId: 'test-chatroom-456', role: 'planner', cli: 'chatroom' }
    );
    const block = lines.join('\n');
    expect(block.match(/<interaction type="command">/g)).toHaveLength(2);
  });

  test('escapes content next to interactions and nests interaction inside the attachment', () => {
    const lines = renderDeliveryAttachmentsBlock(
      {
        attachedBacklogItems: [{ _id: 'item-111', content: 'foo & bar <baz>', status: 'pending' }],
      },
      { chatroomId: 'test-chatroom-456', role: 'planner', cli: 'chatroom' }
    );
    const block = lines.join('\n');
    expect(block).toContain('<content>foo &amp; bar &lt;baz&gt;</content>');
    const attachmentStart = block.indexOf('<attachment type="backlog"');
    const attachmentEnd = block.indexOf('</attachment>');
    const interactionIndex = block.indexOf('<interaction type="command">');
    expect(interactionIndex).toBeGreaterThan(attachmentStart);
    expect(interactionIndex).toBeLessThan(attachmentEnd);
  });
});

describe('snippet attachments', () => {
  test('renders snippet XML in attachments block', () => {
    const lines = renderDeliveryAttachmentsBlock(
      {
        attachedSnippets: [
          {
            reference: 'attachment-reference-001',
            fileSource: './windsurfrules',
            selectedContent: '# Shadcn',
          },
        ],
      },
      { chatroomId: 'test-chatroom-000', role: 'builder', cli: 'chatroom' }
    );
    const block = lines.join('\n');
    expect(block).toContain('<attachments>');
    expect(block).toContain('<attachment type="snippet" reference="attachment-reference-001">');
    expect(block).toContain('file-source="./windsurfrules"');
    expect(block).toContain('# Shadcn');
    expect(block).not.toContain('type="message"');
  });

  test('renders backlog and snippet attachments in same block', () => {
    const lines = renderDeliveryAttachmentsBlock(
      {
        attachedBacklogItems: [{ _id: 'item-111', content: 'Backlog task', status: 'pending' }],
        attachedSnippets: [
          {
            reference: 'attachment-reference-001',
            fileSource: 'src/foo.ts',
            selectedContent: 'const x = 1;',
          },
        ],
      },
      { chatroomId: 'test-chatroom-000', role: 'builder', cli: 'chatroom' }
    );
    const block = lines.join('\n');
    expect(block).toContain('<attachments>');
    expect(block).toContain('type="backlog" backlog-item-id="item-111"');
    expect(block).toContain('<attachment type="snippet" reference="attachment-reference-001">');
    expect(block).toContain('file-source="src/foo.ts"');
    expect(block.match(/<attachments>/g)?.length).toBe(1);
    expect(block.match(/<\/attachments>/g)?.length).toBe(1);
  });
});

describe('task attachments', () => {
  test('renders task XML with task-id attribute', () => {
    const lines = renderDeliveryAttachmentsBlock(
      {
        attachedTasks: [{ _id: 'task-abc123', content: 'Fix login redirect', status: 'backlog' }],
      },
      { chatroomId: 'test-chatroom-000', role: 'builder', cli: 'chatroom' }
    );
    const block = lines.join('\n');
    expect(block).toContain('<attachments>');
    expect(block).toContain('type="task" task-id="task-abc123"');
    expect(block).toContain('<content>Fix login redirect</content>');
    expect(block).not.toMatch(/\[BACKLOG\]/);
    expect(block).not.toContain('<hint');
    expect(block).not.toContain('<interactions>');
  });
});

describe('message attachments', () => {
  test('renders message XML with message-id attribute', () => {
    const lines = renderDeliveryAttachmentsBlock(
      {
        attachedMessages: [
          { _id: 'msg-abc123', content: 'Some context message', senderRole: 'builder' },
        ],
      },
      { chatroomId: 'test-chatroom-000', role: 'builder', cli: 'chatroom' }
    );
    const block = lines.join('\n');
    expect(block).toContain('<attachments>');
    expect(block).toContain('type="message" message-id="msg-abc123"');
    expect(block).toContain('<sender-role>builder</sender-role>');
    expect(block).toContain('<content>Some context message</content>');
    expect(block).not.toContain('From: builder');
  });

  test('renders all attachment kinds in one block', () => {
    const lines = renderDeliveryAttachmentsBlock(
      {
        attachedBacklogItems: [{ _id: 'item-111', content: 'Backlog task', status: 'pending' }],
        attachedTasks: [{ _id: 'task-222', content: 'Prior task', status: 'completed' }],
        attachedMessages: [{ _id: 'msg-333', content: 'Context', senderRole: 'user' }],
        attachedSnippets: [
          {
            reference: 'attachment-reference-001',
            fileSource: 'src/foo.ts',
            selectedContent: 'const x = 1;',
          },
        ],
      },
      { chatroomId: 'test-chatroom-000', role: 'builder', cli: 'chatroom' }
    );
    const block = lines.join('\n');
    expect(block).toContain('type="backlog" backlog-item-id="item-111"');
    expect(block).toContain('type="task" task-id="task-222"');
    expect(block).toContain('type="message" message-id="msg-333"');
    expect(block).toContain('type="snippet" reference="attachment-reference-001"');
    expect(block.match(/<attachments>/g)?.length).toBe(1);
  });
});

describe('document attachments', () => {
  const ctx = { chatroomId: 'room-1', role: 'builder', cli: 'chatroom' };
  const available = {
    status: 'available' as const,
    _id: 'doc_artifact_123',
    kind: 'design',
    label: 'Release notes',
    authorRole: 'architect',
    version: 2,
    currentVersion: 3,
  };

  test('renders identity, pinned citation, versions and the exact read command', () => {
    const block = renderDeliveryAttachmentsBlock({ attachedDocuments: [available] }, ctx).join(
      '\n'
    );
    expect(block).toContain('type="document" document-id="doc_artifact_123"');
    expect(block).toContain('<citation>doc_artifact_123@2</citation>');
    expect(block).toContain('<kind>design</kind>');
    expect(block).toContain('<label>Release notes</label>');
    expect(block).toContain('<author>architect</author>');
    expect(block).toContain('<version>2</version>');
    expect(block).toContain('<current-version>3</current-version>');
    expect(block).toContain(
      '<read-command>chatroom document read --chatroom-id="room-1" --role="builder" --document-id "doc_artifact_123"</read-command>'
    );
  });

  test('omits current-version when the pinned version is the latest', () => {
    const block = renderDeliveryAttachmentsBlock(
      { attachedDocuments: [{ ...available, currentVersion: null }] },
      ctx
    ).join('\n');
    expect(block).not.toContain('<current-version>');
  });

  test('renders a missing or foreign reference as unavailable with the list command', () => {
    for (const status of ['missing', 'foreign'] as const) {
      const block = renderDeliveryAttachmentsBlock(
        { attachedDocuments: [{ status, _id: 'doc_artifact_123' }] },
        ctx
      ).join('\n');
      expect(block).toContain(
        'type="document" document-id="doc_artifact_123" status="unavailable"'
      );
      expect(block).toContain('<citation>doc_artifact_123</citation>');
      expect(block).toContain('<note>This document cannot be read in this room.</note>');
      expect(block).toContain(
        '<list-command>chatroom document list --chatroom-id="room-1" --role="builder"</list-command>'
      );
      expect(block).not.toContain('<kind>');
      expect(block).not.toContain('<label>');
      expect(block).not.toContain('<author>');
      expect(block).not.toContain('<version>');
    }
  });

  test('appends document lines after snippet lines in the same block', () => {
    const block = renderDeliveryAttachmentsBlock(
      {
        attachedSnippets: [
          { reference: 'ref', fileSource: 'a.ts', selectedContent: 'const x = 1;' },
        ],
        attachedDocuments: [available],
      },
      ctx
    ).join('\n');
    expect(block.indexOf('type="snippet"')).toBeGreaterThan(-1);
    expect(block.indexOf('type="document"')).toBeGreaterThan(block.indexOf('type="snippet"'));
  });
});

test('renders the selected complete session command with one XML escaping pass', () => {
  const xml = renderDeliveryAttachmentsBlock(
    {
      attachedMessages: [
        {
          _id: 'old',
          content: 'Earlier & discussion',
          senderRole: 'prime',
          sessionId: 'marker<&"',
        },
      ],
    },
    { chatroomId: 'room&', role: 'refine<', cli: 'bun run src/index.ts' }
  ).join('\n');
  expect(xml).toContain('message-id="old" session-id="marker&lt;&amp;&quot;"');
  expect(xml).toContain(
    'bun run src/index.ts messages download-complete --chatroom-id="room&amp;" --role="refine&lt;" --session-id="marker&lt;&amp;""'
  );
  expect(xml).not.toContain('&amp;amp;');
  expect(xml).not.toContain('--max-messages');
});

test.each([
  {
    sessionId: null,
    expected: [
      '',
      '<attachments>',
      '  <attachment type="message" message-id="old">',
      '    <sender-role>prime</sender-role>',
      '    <content>Earlier</content>',
      '    <session-context>This message predates the first New Session marker.</session-context>',
      '  </attachment>',
      '</attachments>',
    ].join('\n'),
  },
  {
    sessionId: undefined,
    expected: [
      '',
      '<attachments>',
      '  <attachment type="message" message-id="old">',
      '    <sender-role>prime</sender-role>',
      '    <content>Earlier</content>',
      '    <session-context>Conversation session context is unavailable.</session-context>',
      '  </attachment>',
      '</attachments>',
    ].join('\n'),
  },
])('renders only a session context note when context is $sessionId', ({ sessionId, expected }) => {
  const xml = renderDeliveryAttachmentsBlock(
    {
      attachedMessages: [
        {
          _id: 'old',
          content: 'Earlier',
          senderRole: 'prime',
          sessionId,
        },
      ],
    },
    { chatroomId: 'room', role: 'refine', cli: 'chatroom' }
  ).join('\n');
  expect(xml).toBe(expected);
  expect(xml).not.toContain('<hint');
  expect(xml).not.toContain('session-id=');
  expect(xml).not.toContain('<interactions>');
  expect(xml).not.toContain('download');
});

describe('content-only attachments', () => {
  test('no attachment kind renders a hint element', () => {
    const block = renderDeliveryAttachmentsBlock(
      {
        attachedBacklogItems: [{ _id: 'item-1', content: 'Backlog', status: 'pending' }],
        attachedTasks: [{ _id: 'task-1', content: 'Task', status: 'backlog' }],
        attachedMessages: [
          {
            _id: 'msg-marker',
            content: 'Session marker',
            senderRole: 'user',
            sessionId: 'marker-1',
          },
          { _id: 'msg-null', content: 'No marker', senderRole: 'user', sessionId: null },
          { _id: 'msg-absent', content: 'Old payload', senderRole: 'user' },
        ],
        attachedSnippets: [{ reference: 'ref-1', fileSource: 'a.ts', selectedContent: 'x' }],
        attachedDocuments: [
          {
            status: 'available',
            _id: 'doc_1',
            kind: 'design',
            label: 'Label',
            authorRole: 'architect',
            version: 1,
            currentVersion: null,
          },
        ],
      },
      { chatroomId: 'room-1', role: 'builder', cli: 'chatroom' }
    ).join('\n');
    expect(block).not.toContain('<hint');
    expect(block).not.toContain('Work on this item');
    expect(block).not.toContain('Referenced task attached by user');
    expect(block).not.toContain('Download every timeline message');
    expect(block).toContain(
      '<session-context>This message predates the first New Session marker.</session-context>'
    );
    expect(block).toContain(
      '<session-context>Conversation session context is unavailable.</session-context>'
    );
  });
});
