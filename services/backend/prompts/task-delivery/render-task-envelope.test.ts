import { describe, expect, test } from 'vitest';

import { renderTaskEnvelopeLines } from './render-task-envelope';

const BASE_PARAMS = {
  chatroomId: 'room-id',
  role: 'builder',
  isEntryPoint: false,
  deliveryMode: 'cli' as const,
};

describe('renderTaskEnvelopeLines', () => {
  test('renders task-id attribute when message is null', () => {
    const lines = renderTaskEnvelopeLines({
      ...BASE_PARAMS,
      task: { _id: 'task-001', content: 'Do the work' },
      message: null,
    });
    const openTag = lines[0];
    expect(openTag).toContain('task-id="task-001"');
    expect(openTag).not.toContain('origin-message-id');
    expect(openTag).not.toContain('sender=');
    expect(openTag).not.toContain('new-session');
  });

  test('renders new-session="true" for a user task that requests a new session', () => {
    const lines = renderTaskEnvelopeLines({
      ...BASE_PARAMS,
      task: { _id: 'task-002a', content: 'Start fresh' },
      message: { _id: 'msg-001a', senderRole: 'user' },
      startsNewSession: true,
    });
    expect(lines[0]).toBe(
      '<task task-id="task-002a" origin-message-id="msg-001a" sender="user" new-session="true">'
    );
  });

  test('renders new-session="false" for a user task that continues', () => {
    const lines = renderTaskEnvelopeLines({
      ...BASE_PARAMS,
      task: { _id: 'task-002b', content: 'Continue' },
      message: { _id: 'msg-001b', senderRole: 'user' },
      startsNewSession: false,
    });
    expect(lines[0]).toBe(
      '<task task-id="task-002b" origin-message-id="msg-001b" sender="user" new-session="false">'
    );
  });

  test('renders new-session="false" when a user task omits the marker', () => {
    const lines = renderTaskEnvelopeLines({
      ...BASE_PARAMS,
      task: { _id: 'task-002c', content: 'Legacy task' },
      message: { _id: 'msg-001c', senderRole: 'user' },
    });
    expect(lines[0]).toContain('new-session="false"');
  });

  test('omits new-session for a handoff task even when the policy requests a new session', () => {
    const lines = renderTaskEnvelopeLines({
      ...BASE_PARAMS,
      task: { _id: 'task-002d', content: 'Handoff work' },
      message: { _id: 'msg-001d', senderRole: 'builder' },
      startsNewSession: true,
    });
    expect(lines[0]).not.toContain('new-session');
    expect(lines[0]).toContain('sender="builder"');
  });

  test('renders origin-message-id and sender attributes when message exists', () => {
    const lines = renderTaskEnvelopeLines({
      ...BASE_PARAMS,
      task: { _id: 'task-002', content: 'Fix the bug' },
      message: { _id: 'msg-001', senderRole: 'user' },
    });
    const openTag = lines[0];
    expect(openTag).toContain('task-id="task-002"');
    expect(openTag).toContain('origin-message-id="msg-001"');
    expect(openTag).toContain('sender="user"');
  });

  test('renders message block with sender, message-id, and content', () => {
    const lines = renderTaskEnvelopeLines({
      ...BASE_PARAMS,
      task: { _id: 'task-003', content: 'Implement feature' },
      message: { _id: 'msg-002', senderRole: 'planner' },
    });
    const output = lines.join('\n');
    expect(output).toContain('<message sender="planner" message-id="msg-002">');
    expect(output).toContain('<message-content>');
    expect(output).toContain('Implement feature');
    expect(output).toContain('</message-content>');
    expect(output).toContain('</message>');
  });

  test('escapes XML special characters in content', () => {
    const lines = renderTaskEnvelopeLines({
      ...BASE_PARAMS,
      task: { _id: 'task-004', content: 'Use <b>bold</b> & "quotes"' },
      message: { _id: 'msg-003', senderRole: 'user' },
    });
    const output = lines.join('\n');
    expect(output).toContain('&lt;b&gt;bold&lt;/b&gt;');
    expect(output).toContain('&amp;');
    // Double quotes in text content are valid XML and do not need escaping
    expect(output).toContain('"quotes"');
  });

  test('attachments appear before message block when attachments exist', () => {
    const lines = renderTaskEnvelopeLines({
      ...BASE_PARAMS,
      task: { _id: 'task-005', content: 'Main content' },
      message: { _id: 'msg-004', senderRole: 'user' },
      sourceAttachments: {
        attachedBacklogItems: [
          { _id: 'bl-001', status: 'backlog', content: 'Backlog item content' },
        ],
      },
    });
    const output = lines.join('\n');
    expect(output.indexOf('<attachments>')).toBeLessThan(output.indexOf('<message sender='));
    expect(output.indexOf('<message-content>')).toBeGreaterThan(output.indexOf('</attachments>'));
  });

  test('standing instructions appear above attachments and escape XML', () => {
    const lines = renderTaskEnvelopeLines({
      ...BASE_PARAMS,
      task: { _id: 'task-005b', content: 'Main content' },
      message: { _id: 'msg-004b', senderRole: 'user' },
      standingInstructions: 'Prefer <strict> mode & tests',
      sourceAttachments: {
        attachedBacklogItems: [
          { _id: 'bl-001', status: 'backlog', content: 'Backlog item content' },
        ],
      },
    });
    const output = lines.join('\n');
    expect(output).toContain('<instruction>');
    expect(output).toContain('Prefer &lt;strict&gt; mode &amp; tests');
    expect(output.indexOf('<instruction>')).toBeLessThan(output.indexOf('<attachments>'));
    expect(output.indexOf('</instruction>')).toBeLessThan(output.indexOf('<attachments>'));
    expect(output.indexOf('<attachments>')).toBeLessThan(output.indexOf('<message sender='));
  });

  test('includes intake note when provided', () => {
    const lines = renderTaskEnvelopeLines({
      ...BASE_PARAMS,
      task: { _id: 'task-006', content: 'Do work' },
      message: { _id: 'msg-005', senderRole: 'user' },
      intakeNote: 'Begin working from the task content above.',
    });
    const output = lines.join('\n');
    expect(output).toContain('<intake-note>');
    expect(output).toContain('Begin working from the task content above.');
    expect(output).toContain('</intake-note>');
  });
});
