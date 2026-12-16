import { describe, expect, test } from 'vitest';

import { getCompactionRecoveryNote, getCompactionRecoveryOneLiner } from './reminder';

const CONTEXT_REFERENCE = /chatroom context|context read/i;

const PARAMS = {
  cli: 'chatroom',
  chatroomId: 'chat-1',
} as const;

const renderers: [string, (role: string) => string][] = [
  ['note', (role) => getCompactionRecoveryNote({ ...PARAMS, role })],
  ['one-liner', (role) => getCompactionRecoveryOneLiner({ ...PARAMS, role })],
];

describe.each(renderers)('compaction recovery %s', (_name, render) => {
  test('reloads the prompt and lists the conversation sessions', () => {
    const output = render('reviewer');

    expect(output).toContain('get-system-prompt');
    expect(output).toContain('chatroom messages sessions --chatroom-id="chat-1" --role="reviewer"');
    expect(output).toContain(
      'chatroom messages download --chatroom-id="chat-1" --role="reviewer" --session-id="<session-id>"'
    );
    expect(output.toLowerCase()).toContain('conversation session');
    expect(output).not.toContain('latest page');
    expect(output).not.toMatch(CONTEXT_REFERENCE);
  });

  test('names exactly one download command and no anchor command', () => {
    const output = render('reviewer');
    expect(output).not.toContain('messages anchor');
    expect(output).not.toContain('--since-message-id');
    expect(output.match(/chatroom messages download/g)).toHaveLength(1);
  });

  test('recovers a non-reviewer role through the conversation session, not context read', () => {
    const output = render('builder');

    expect(output).toContain('get-system-prompt');
    expect(output).toContain('chatroom messages sessions --chatroom-id="chat-1" --role="builder"');
    expect(output).toContain(
      'chatroom messages download --chatroom-id="chat-1" --role="builder" --session-id="<session-id>"'
    );
    expect(output).not.toContain('context read');
  });

  test('treats the reviewer role case-insensitively', () => {
    expect(render('Reviewer')).not.toMatch(CONTEXT_REFERENCE);
  });
});

describe('compaction recovery note', () => {
  test('lists the conversation sessions and downloads the one that holds the subject', () => {
    expect(getCompactionRecoveryNote({ ...PARAMS, role: 'reviewer' })).toContain(
      'list the conversation sessions and download the one that holds your reviewer request'
    );
    expect(getCompactionRecoveryNote({ ...PARAMS, role: 'builder' })).toContain(
      'list the conversation sessions and download the one that holds your current task'
    );
  });

  test('names the reviewer request as the subject for the reviewer', () => {
    expect(getCompactionRecoveryNote({ ...PARAMS, role: 'reviewer' })).toContain(
      'your reviewer request'
    );
    expect(getCompactionRecoveryNote({ ...PARAMS, role: 'Reviewer' })).toContain(
      'your reviewer request'
    );
  });

  test('names the current task as the subject for other roles', () => {
    expect(getCompactionRecoveryNote({ ...PARAMS, role: 'builder' })).toContain(
      'your current task'
    );
  });
});
