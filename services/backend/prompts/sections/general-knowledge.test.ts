import { describe, expect, it } from 'vitest';

import { getGeneralKnowledgeSections } from './general-knowledge';

describe('general knowledge sections', () => {
  it('composes glossary, history, commands, and recovery guidance', () => {
    const text = getGeneralKnowledgeSections({
      chatroomId: 'room',
      role: 'builder',
      cli: 'chatroom',
    })
      .map((section) => section.content)
      .join('\n');
    expect(text).toContain('# Glossary');
    expect(text).toContain('`defragmentation` (1 skill available)');
    expect(text).toContain('`user-centricity` (1 skill available)');
    expect(text).toContain('`data-design` (1 skill available)');
    expect(text).not.toContain('`structural-decisions` (1 skill available)');
    expect(text).not.toMatch(/chatroom context|context read/i);
    expect(text).toContain('messages download');
    expect(text).toContain('truncated=true');
    expect(text).toContain('get-system-prompt');
    expect(text).toContain('get-role-guidance');
  });
  it('renders the same reference text for the verifier and other roles', () => {
    const render = (role: string) =>
      getGeneralKnowledgeSections({ chatroomId: 'room', role, cli: 'chatroom' })
        .map((section) => section.content)
        .join('\n');
    expect(render('builder').replaceAll('builder', '<role>')).toBe(
      render('verifier').replaceAll('verifier', '<role>')
    );
  });
  it('drops every context-read reference for the verifier', () => {
    const text = getGeneralKnowledgeSections({
      chatroomId: 'room',
      role: 'verifier',
      cli: 'chatroom',
    })
      .map((section) => section.content)
      .join('\n');
    expect(text).toContain('messages download');
    expect(text).toContain('messages sessions');
    expect(text).not.toContain('messages pages');
    expect(text).not.toContain('messages anchor');
    expect(text).not.toMatch(/chatroom context|context read/i);
  });
  it('opens the verifier history-retrieval sentence with Run', () => {
    const text = getGeneralKnowledgeSections({
      chatroomId: 'room',
      role: 'verifier',
      cli: 'chatroom',
    })
      .map((section) => section.content)
      .join('\n');
    expect(text).toContain('**History retrieval:** Run `');
    expect(text).not.toMatch(/\*\*History retrieval:\*\* run /);
  });
  it('renders the resolved CLI command in the history-retrieval sentence', () => {
    const text = getGeneralKnowledgeSections({
      chatroomId: 'room',
      role: 'verifier',
      cli: 'my-cli',
    })
      .map((section) => section.content)
      .join('\n');
    expect(text).toContain(
      '**History retrieval:** Run `my-cli messages sessions --chatroom-id="room" --role="verifier"`'
    );
    expect(text).toContain(
      'then download the session you need with `my-cli messages download --chatroom-id="room" --role="verifier" --session-id="<session-id>"`'
    );
    expect(text).not.toContain('Run `messages pages` and `messages download`');
  });
  it('can omit history for wrappers', () => {
    expect(
      getGeneralKnowledgeSections(
        { chatroomId: 'room', role: 'enhancer', cli: 'chatroom' },
        { includeHistory: false }
      ).map((s) => s.id)
    ).not.toContain('history-retrieval');
  });
});
