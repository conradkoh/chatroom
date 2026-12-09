import { describe, expect, test } from 'vitest';

import { getHistoryRetrievalGuidance } from './guidance';

const PARAMS = {
  chatroomId: 'room-1',
  role: 'planner',
  cli: 'chatroom',
} as const;

describe('getHistoryRetrievalGuidance', () => {
  test('includes source priority and truncation guidance', () => {
    const text = getHistoryRetrievalGuidance(PARAMS);
    expect(text).not.toMatch(/chatroom context|context read/i);
    expect(text).toContain('messages download');
    expect(text).toContain('truncated=true');
    expect(text).toContain('absolute path printed by the CLI');
  });

  test('defines a conversation session and separates it from the harness session', () => {
    const text = getHistoryRetrievalGuidance(PARAMS);
    expect(text).toContain('**Conversation session:**');
    expect(text.match(/\*\*Conversation session:\*\*/g)).toHaveLength(1);
    expect(text).toContain(
      'A conversation session is chatroom history; it is not the harness `session`.'
    );
    expect(text).toContain('**New Session marker:**');
    expect(text).toContain('new-session="false"');
    expect(text).toContain('new-session="true"');
    expect(text).toContain('read the session that contains the message');
    expect(text).toContain('the message is before the first New Session marker');
    expect(text).toContain('Read no session.');
    expect(text).toContain('no New Session marker exists');
  });

  test('recommends the session commands and no page command', () => {
    const text = getHistoryRetrievalGuidance(PARAMS);
    expect(text).toContain('chatroom messages sessions --chatroom-id="room-1" --role="planner"');
    expect(text).toContain(
      'chatroom messages download --chatroom-id="room-1" --role="planner" --session-id="<session-id>"'
    );
    expect(text).toContain('--before=<n>');
    expect(text).toContain('`messages download` takes no `--before` or `--after` flag');
    expect(text).not.toContain('messages pages');
    expect(text).not.toContain('--page-id');
    expect(text).not.toContain('chatroom start');
    expect(text).not.toContain('latest page');
  });

  test('names none of the removed history forms', () => {
    const text = getHistoryRetrievalGuidance(PARAMS);
    for (const forbidden of [
      'messages anchor',
      '--since-message-id',
      '--format=linear',
      '--limit=',
      'No cursor',
      'slice',
    ]) {
      expect(text).not.toContain(forbidden);
    }
  });

  test('renders the same source bullets for the verifier and other roles', () => {
    const render = (role: string) =>
      getHistoryRetrievalGuidance({ chatroomId: 'room-1', role, cli: 'chatroom' });
    expect(render('builder').replaceAll('builder', '<role>')).toBe(
      render('verifier').replaceAll('verifier', '<role>')
    );
  });

  test('names no removed context command', () => {
    const text = getHistoryRetrievalGuidance({
      chatroomId: 'room-1',
      role: 'verifier',
      cli: 'chatroom',
    });
    expect(text).not.toMatch(/chatroom context|context read/i);
    expect(text).toContain('messages download');
    expect(text).toContain('messages sessions');
  });
});
