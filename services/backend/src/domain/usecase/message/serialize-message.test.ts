import { describe, expect, it } from 'vitest';

import { serializeMessage } from './serialize-message';
import type { Message, MessageType } from '../../entities/message';

const message: Message = {
  _id: 'm1',
  _creationTime: 0,
  senderRole: 'builder',
  targetRole: 'planner',
  type: 'message',
  content: 'A < B',
  attachedSnippets: [{ reference: 's', fileSource: 'a.ts', selectedContent: 'const x = 1;' }],
  attachedMessages: [{ _id: 'm2', content: 'prior', senderRole: 'user', _creationTime: 0 }],
  attachedBacklogItems: [{ id: 'b', content: 'work', status: 'open' }],
  attachedTasks: [{ _id: 't', content: 'task', backlogStatus: 'todo' }],
  task: { _id: 't0', status: 'open', content: 'linked' },
};
const notice: Message = {
  _id: 'n1',
  _creationTime: 0,
  senderRole: 'builder',
  targetRole: 'user',
  type: 'notice',
  content: 'Heads up',
};
describe('serializeMessage', () => {
  it('renders all attachments in linear and context profiles', () => {
    expect(
      serializeMessage(message, { profile: 'linear', chatroomId: 'c', role: 'builder' })
    ).toContain('<attachments>');
    const context = serializeMessage(message, {
      profile: 'context-xml',
      chatroomId: 'c',
      role: 'builder',
    });
    expect(context).toContain('type="snippet"');
    expect(context).toContain('type="message"');
    expect(context).toContain('<task');
  });
  it('escapes task-origin content and omits attachments', () => {
    const output = serializeMessage(message, { profile: 'task-origin' });
    expect(output).toContain('A &lt; B');
    expect(output).not.toContain('<attachments>');
  });
  it('omits empty attachment blocks', () => {
    expect(serializeMessage(notice, { profile: 'linear' })).not.toContain('<attachments>');
  });
  it('renders a notice as from the agent, never from the user (context-xml)', () => {
    const xml = serializeMessage(notice, {
      profile: 'context-xml',
      chatroomId: 'c',
      role: 'builder',
    });
    expect(xml).toContain('from="builder"');
    expect(xml).toContain('to="user"');
    expect(xml).toContain('type="notice"');
    expect(xml).not.toContain('from="user"');
  });
  it('renders a notice with an agent → user linear header and no user prefix', () => {
    const output = serializeMessage(notice, {
      profile: 'linear',
      chatroomId: 'c',
      role: 'builder',
    });
    expect(output).toContain('builder → user');
    expect(output).toContain('Heads up');
    expect(output).not.toContain('user |');
  });
  it('renders a user message as from the user (context-xml)', () => {
    const userMessage: Message = {
      _id: 'u1',
      _creationTime: 0,
      senderRole: 'user',
      targetRole: 'builder',
      type: 'message',
      content: 'Do it',
    };
    const xml = serializeMessage(userMessage, {
      profile: 'context-xml',
      chatroomId: 'c',
      role: 'builder',
    });
    expect(xml).toContain('from="user"');
  });
});

describe('wire attachment normalization', () => {
  it('renders task attachments carrying the wire backlogStatus name', () => {
    const withTask = {
      ...notice,
      attachedTasks: [{ _id: 't', content: 'task', backlogStatus: 'todo' }],
    };
    const xml = serializeMessage(withTask, {
      profile: 'context-xml',
      chatroomId: 'c',
      role: 'builder',
    });
    expect(xml).toContain('type="task" task-id="t"');
    expect(xml).toContain('task');
    expect(
      serializeMessage(withTask, { profile: 'linear', chatroomId: 'c', role: 'builder' })
    ).toBe(
      '1970-01-01T00:00:00.000Z | builder → user\n\n<attachments>\n  <attachment type="task" task-id="t">\n    <content>task</content>\n    <hint>Referenced task attached by user.</hint>\n  </attachment>\n</attachments>\n\nHeads up'
    );
  });

  it('renders backlog attachments carrying the wire id name', () => {
    const withBacklog = {
      ...notice,
      attachedBacklogItems: [{ id: 'b', content: 'work', status: 'open' }],
    };
    const xml = serializeMessage(withBacklog, {
      profile: 'context-xml',
      chatroomId: 'c',
      role: 'builder',
    });
    expect(xml).toContain('type="backlog" backlog-item-id="b"');
    expect(xml).toContain('work');
    expect(
      serializeMessage(withBacklog, { profile: 'linear', chatroomId: 'c', role: 'builder' })
    ).toContain('<attachment type="backlog" backlog-item-id="b">\n    <content>work</content>');
  });

  it('preserves message and snippet attachments', () => {
    const xml = serializeMessage(
      {
        ...notice,
        attachedMessages: [
          { _id: 'm2', content: 'related', senderRole: 'planner', _creationTime: 0 },
        ],
        attachedSnippets: [
          { reference: 'src/a.ts', fileSource: 'workspace', selectedContent: 'code' },
        ],
      },
      { profile: 'context-xml', chatroomId: 'c', role: 'builder' }
    );
    expect(xml).toContain('type="message" message-id="m2"');
    expect(xml).toContain('type="snippet" reference="src/a.ts"');
  });

  it('renders the nested task as a context-xml <task> block', () => {
    const xml = serializeMessage(
      { ...notice, task: { _id: 't1', status: 'in_progress', content: 'Do it' } },
      { profile: 'context-xml' }
    );
    expect(xml).toContain('<task id="t1" status="in_progress">');
    expect(xml).toContain('Do it');
  });

  it('omits the <task> block when there is no nested task snapshot', () => {
    expect(serializeMessage({ ...notice, taskId: 't1' }, { profile: 'context-xml' })).not.toContain(
      '<task'
    );
    expect(serializeMessage(notice, { profile: 'context-xml' })).not.toContain('<task');
  });
});

describe('linear header sender snapshot', () => {
  it('appends harness and model to the first line', () => {
    const output = serializeMessage(
      { ...notice, senderAgent: { harness: 'claude-sdk', model: 'anthropic/claude-sonnet-4' } },
      { profile: 'linear' }
    );
    expect(output.split('\n')[0]).toBe(
      '1970-01-01T00:00:00.000Z | builder → user | harness=claude-sdk model=anthropic/claude-sonnet-4'
    );
  });
  it('appends harness only when the snapshot has no model', () => {
    const output = serializeMessage(
      { ...notice, senderAgent: { harness: 'codex-sdk' } },
      { profile: 'linear' }
    );
    expect(output.split('\n')[0]).toBe(
      '1970-01-01T00:00:00.000Z | builder → user | harness=codex-sdk'
    );
  });
  it('leaves the output byte-identical when there is no snapshot', () => {
    expect(serializeMessage(notice, { profile: 'linear' })).toBe(
      '1970-01-01T00:00:00.000Z | builder → user\n\nHeads up'
    );
  });
  it('never changes the context-xml or task-origin profiles', () => {
    const withSnapshot = { ...notice, senderAgent: { harness: 'claude-sdk', model: 'm' } };
    expect(
      serializeMessage(withSnapshot, { profile: 'context-xml', chatroomId: 'c', role: 'builder' })
    ).toBe(serializeMessage(notice, { profile: 'context-xml', chatroomId: 'c', role: 'builder' }));
    expect(serializeMessage(withSnapshot, { profile: 'task-origin' })).toBe(
      serializeMessage(notice, { profile: 'task-origin' })
    );
  });
});

describe('linear new-session marker', () => {
  it('appends new-session to the header when the page starts a new session', () => {
    expect(serializeMessage(notice, { profile: 'linear', startsNewSession: true })).toBe(
      '1970-01-01T00:00:00.000Z | builder → user | new-session\n\nHeads up'
    );
  });

  it('leaves the header unchanged when the marker is false or absent', () => {
    const expected = '1970-01-01T00:00:00.000Z | builder → user\n\nHeads up';
    expect(serializeMessage(notice, { profile: 'linear', startsNewSession: false })).toBe(expected);
    expect(serializeMessage(notice, { profile: 'linear' })).toBe(expected);
  });

  it('places the marker after the type tag and the sender snapshot', () => {
    const planWithSnapshot: Message = {
      _id: 'p2',
      _creationTime: 0,
      senderRole: 'specifier',
      type: 'plan',
      content: '# Plan',
      senderAgent: { harness: 'claude-sdk', model: 'm' },
    };
    expect(
      serializeMessage(planWithSnapshot, { profile: 'linear', startsNewSession: true }).split(
        '\n'
      )[0]
    ).toBe(
      '1970-01-01T00:00:00.000Z | specifier | type=plan | harness=claude-sdk model=m | new-session'
    );
  });

  it('never changes the context-xml or task-origin profiles', () => {
    expect(
      serializeMessage(notice, {
        profile: 'context-xml',
        chatroomId: 'c',
        role: 'builder',
        startsNewSession: true,
      })
    ).toBe(serializeMessage(notice, { profile: 'context-xml', chatroomId: 'c', role: 'builder' }));
    expect(serializeMessage(notice, { profile: 'task-origin', startsNewSession: true })).toBe(
      serializeMessage(notice, { profile: 'task-origin' })
    );
  });
});

describe('linear plan tagging', () => {
  const base: Message = {
    _id: 'p1',
    _creationTime: 0,
    senderRole: 'specifier',
    type: 'plan',
    content: '# Plan\n\n## Phases\n- P1 — One',
  };

  it('tags plan messages with type=plan in the linear header', () => {
    expect(serializeMessage(base, { profile: 'linear' })).toBe(
      `1970-01-01T00:00:00.000Z | specifier | type=plan\n\n${base.content}`
    );
  });

  it('tags before the sender snapshot when both are present', () => {
    expect(
      serializeMessage(
        { ...base, senderAgent: { harness: 'claude-sdk', model: 'm' } },
        { profile: 'linear' }
      ).split('\n')[0]
    ).toBe('1970-01-01T00:00:00.000Z | specifier | type=plan | harness=claude-sdk model=m');
  });

  it('leaves every other message type byte-identical', () => {
    const otherTypes: MessageType[] = [
      'message',
      'handoff',
      'join',
      'progress',
      'new-context',
      'notice',
    ];
    for (const type of otherTypes) {
      const tagged: Message = { ...base, type };
      expect(serializeMessage(tagged, { profile: 'linear' })).toBe(
        `1970-01-01T00:00:00.000Z | specifier\n\n${base.content}`
      );
    }
  });

  it('does not tag plan content in the context-xml profile', () => {
    const xml = serializeMessage(base, {
      profile: 'context-xml',
      chatroomId: 'c',
      role: 'specifier',
    });
    expect(xml).toContain('type="plan"');
    expect(xml).not.toContain('| type=plan');
  });
});

describe('linear grounding tagging', () => {
  const base: Message = {
    _id: 'g1',
    _creationTime: 0,
    senderRole: 'specifier',
    type: 'grounding',
    content: '# Grounding: Add grounding messages\n\n## Request\n- Add it.',
  };

  it('tags grounding messages with type=grounding in the linear header', () => {
    expect(serializeMessage(base, { profile: 'linear' })).toBe(
      `1970-01-01T00:00:00.000Z | specifier | type=grounding\n\n${base.content}`
    );
  });
});

describe('linear document tagging', () => {
  const base: Message = {
    _id: 'd1',
    _creationTime: 0,
    senderRole: 'architect',
    type: 'document',
    content: '**Release notes** (design, version 2)\n\nCite as: doc123@2',
    documentId: 'doc123',
    documentGroupId: 'group-1',
    documentVersion: 2,
    documentKind: 'design',
    documentLabel: 'Release notes',
  };

  it('tags document messages with type=document in the linear header', () => {
    expect(serializeMessage(base, { profile: 'linear' })).toBe(
      `1970-01-01T00:00:00.000Z | architect | type=document\n\n${base.content}`
    );
  });

  it('carries the label, kind, version and citation without the body', () => {
    const output = serializeMessage(base, { profile: 'linear' });
    expect(output).toContain('Release notes');
    expect(output).toContain('design, version 2');
    expect(output).toContain('Cite as: doc123@2');
  });

  it('emits type="document" in the context-xml profile', () => {
    const xml = serializeMessage(base, {
      profile: 'context-xml',
      chatroomId: 'c',
      role: 'architect',
    });
    expect(xml).toContain('type="document"');
    expect(xml).not.toContain('| type=document');
    expect(xml).toContain('Cite as: doc123@2');
  });
});

describe('document body block', () => {
  const base: Message = {
    _id: 'd1',
    _creationTime: 0,
    senderRole: 'architect',
    type: 'document',
    content: '**Release notes** (design, version 2)\n\nCite as: doc123@2',
    documentId: 'doc123',
    documentGroupId: 'group-1',
    documentVersion: 2,
    documentKind: 'design',
    documentLabel: 'Release notes',
  };
  const rendered: Message = {
    ...base,
    documentBody: {
      status: 'rendered',
      version: 2,
      currentVersion: 3,
      text: '# Release notes\n\nBody text.',
      truncated: false,
    },
  };
  const options = {
    profile: 'linear' as const,
    chatroomId: 'c',
    role: 'architect',
  };

  it('appends the linear block after the stored content', () => {
    const output = serializeMessage(rendered, options);

    expect(output.split('\n')[0]).toBe('1970-01-01T00:00:00.000Z | architect | type=document');
    expect(output).toContain(base.content);
    expect(output).toContain(`${base.content}\n\n[document doc123@2]`);
    expect(output).toContain('Kind: design');
    expect(output).toContain('Version: 2 (current version: 3)');
    expect(output).toContain('Body:');
    expect(output).toContain('# Release notes');
    expect(output).toContain('[/document]');
  });

  it('inserts the context-xml block after </message-content>', () => {
    const xml = serializeMessage(rendered, { ...options, profile: 'context-xml' });

    expect(xml).toContain('from="architect"');
    expect(xml).toContain('type="document"');
    expect(xml).toContain('Cite as: doc123@2');
    const contentEnd = xml.indexOf('</message-content>');
    const blockStart = xml.indexOf('<document document-id="doc123" status="rendered">');
    const messageEnd = xml.lastIndexOf('</message>');
    expect(contentEnd).toBeGreaterThan(-1);
    expect(blockStart).toBeGreaterThan(contentEnd);
    expect(messageEnd).toBeGreaterThan(blockStart);
  });

  it('states an unavailable pinned document instead of a body', () => {
    const unavailable: Message = {
      ...base,
      documentBody: { status: 'unavailable', version: 2 },
    };
    const linear = serializeMessage(unavailable, options);
    expect(linear).toContain('Body: unavailable');
    expect(linear).not.toContain('Read:');

    const xml = serializeMessage(unavailable, { ...options, profile: 'context-xml' });
    expect(xml).toContain('status="unavailable"');
    expect(xml).toContain('<note>Document unavailable in this room.</note>');
    expect(xml).toContain('<list-command>');
  });

  it('states a row outside the history document budget', () => {
    const outside: Message = {
      ...base,
      documentBody: { status: 'not-rendered', version: 2 },
    };
    const linear = serializeMessage(outside, options);
    expect(linear).toContain('Read: chatroom document read');
    expect(linear).toContain('Body: not rendered: history document budget');

    const xml = serializeMessage(outside, { ...options, profile: 'context-xml' });
    expect(xml).toContain('status="not-rendered"');
    expect(xml).toContain('Body not rendered: the history document budget');
    expect(xml).toContain('<read-command>');
  });

  it('serialises a row without a body exactly as before in both profiles', () => {
    expect(serializeMessage(base, options)).toBe(
      `1970-01-01T00:00:00.000Z | architect | type=document\n\n${base.content}`
    );
    expect(serializeMessage(base, { ...options, profile: 'context-xml' })).toBe(
      serializeMessage({ ...base, documentBody: undefined }, { ...options, profile: 'context-xml' })
    );
    expect(serializeMessage(base, { ...options, profile: 'context-xml' })).not.toContain(
      '<document document-id'
    );
  });

  it('leaves the task-origin profile free of the block', () => {
    expect(serializeMessage(rendered, { profile: 'task-origin' })).not.toContain('[document');
    expect(serializeMessage(rendered, { profile: 'task-origin' })).not.toContain('<document ');
  });
});

describe('handoff end-to-end', () => {
  it('renders a handoff row with a snapshot as a linear header', () => {
    const row: Message = {
      _id: 'h1',
      _creationTime: Date.UTC(2026, 10, 22, 10, 0, 0),
      senderRole: 'planner',
      targetRole: 'builder',
      type: 'handoff',
      content: 'go',
      senderAgent: { harness: 'claude-sdk', model: 'anthropic/claude-sonnet-4' },
    };
    expect(serializeMessage(row, { profile: 'linear' }).split('\n')[0]).toBe(
      '2026-11-22T10:00:00.000Z | planner → builder | harness=claude-sdk model=anthropic/claude-sonnet-4'
    );
  });
});

describe('handoff document references', () => {
  const withDocuments: Message = {
    _id: 'h1',
    _creationTime: 0,
    senderRole: 'planner',
    targetRole: 'builder',
    type: 'handoff',
    content: 'Read the designs.',
    attachedDocuments: [
      {
        status: 'available',
        _id: 'doc_v1',
        kind: 'design',
        label: 'Design v1',
        authorRole: 'architect',
        version: 1,
        currentVersion: 2,
      },
      {
        status: 'available',
        _id: 'doc_v2',
        kind: 'design',
        label: 'Design v2',
        authorRole: 'architect',
        version: 2,
        currentVersion: null,
      },
    ],
  };

  it('renders two reference entries in the linear profile', () => {
    const output = serializeMessage(withDocuments, {
      profile: 'linear',
      chatroomId: 'c',
      role: 'builder',
    });
    expect(output.match(/type="document"/g)).toHaveLength(2);
    expect(output).toContain('<citation>doc_v1@1</citation>');
    expect(output).toContain('<citation>doc_v2@2</citation>');
    expect(output).toContain('<current-version>2</current-version>');
    expect(output).toContain(
      '<read-command>chatroom document read --chatroom-id="c" --role="builder" --document-id "doc_v1"</read-command>'
    );
    expect(output).not.toContain('BODY-NEVER-LEAVES');
  });

  it('renders two reference entries in the context-xml profile', () => {
    const xml = serializeMessage(withDocuments, {
      profile: 'context-xml',
      chatroomId: 'c',
      role: 'builder',
    });
    expect(xml.match(/type="document"/g)).toHaveLength(2);
    expect(xml).toContain('<citation>doc_v1@1</citation>');
    expect(xml).toContain(
      '<read-command>chatroom document read --chatroom-id="c" --role="builder" --document-id "doc_v1"</read-command>'
    );
  });

  it('leaves a handoff without references byte-identical', () => {
    const row: Message = {
      _id: 'h2',
      _creationTime: 0,
      senderRole: 'planner',
      targetRole: 'builder',
      type: 'handoff',
      content: 'Plain handoff',
    };
    expect(serializeMessage(row, { profile: 'linear', chatroomId: 'c', role: 'builder' })).toBe(
      '1970-01-01T00:00:00.000Z | planner → builder\n\nPlain handoff'
    );
  });
});
