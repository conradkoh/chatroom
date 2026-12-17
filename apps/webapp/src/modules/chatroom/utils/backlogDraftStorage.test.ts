import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  backlogDraftKey,
  clearBacklogDraft,
  readBacklogDraft,
  saveBacklogDraft,
} from './backlogDraftStorage';

const CHATROOM_ID = 'chatroom-a';

describe('backlogDraftStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('names the key backlog-item-draft:<chatroomId>', () => {
    expect(backlogDraftKey(CHATROOM_ID)).toBe('backlog-item-draft:chatroom-a');
  });

  it('reads back the saved text as JSON with content and updatedAt', () => {
    saveBacklogDraft(CHATROOM_ID, 'Fix the onboarding copy');

    expect(readBacklogDraft(CHATROOM_ID)).toBe('Fix the onboarding copy');
    const raw = localStorage.getItem('backlog-item-draft:chatroom-a');
    expect(raw).not.toBeNull();
    expect(Object.keys(JSON.parse(raw as string)).sort()).toEqual(['content', 'updatedAt']);
  });

  it('returns null for a missing key', () => {
    expect(readBacklogDraft(CHATROOM_ID)).toBeNull();
  });

  it('stores no key for whitespace-only content', () => {
    saveBacklogDraft(CHATROOM_ID, '   \n\t  ');

    expect(localStorage.getItem('backlog-item-draft:chatroom-a')).toBeNull();
  });

  it('reads a whitespace-only stored value as null', () => {
    localStorage.setItem(
      'backlog-item-draft:chatroom-a',
      JSON.stringify({ content: '   ', updatedAt: Date.now() })
    );

    expect(readBacklogDraft(CHATROOM_ID)).toBeNull();
  });

  it('clears an existing key when asked to save whitespace-only content', () => {
    saveBacklogDraft(CHATROOM_ID, 'Keep me');
    saveBacklogDraft(CHATROOM_ID, '  ');

    expect(localStorage.getItem('backlog-item-draft:chatroom-a')).toBeNull();
  });

  it('clears an existing key when asked to save empty text', () => {
    saveBacklogDraft(CHATROOM_ID, 'Keep me');
    saveBacklogDraft(CHATROOM_ID, '');

    expect(localStorage.getItem('backlog-item-draft:chatroom-a')).toBeNull();
  });

  it.each([
    ['corrupt JSON', '{'],
    ['a non-object value', '42'],
    ['a null value', 'null'],
    ['an array', '[]'],
    ['an object with non-string content', JSON.stringify({ content: 7 })],
    ['an object without content', JSON.stringify({ updatedAt: 1 })],
  ])('reads %s as no draft', (_name, raw) => {
    localStorage.setItem('backlog-item-draft:chatroom-a', raw);

    expect(readBacklogDraft(CHATROOM_ID)).toBeNull();
  });

  it('clears the key', () => {
    saveBacklogDraft(CHATROOM_ID, 'Delete me');
    clearBacklogDraft(CHATROOM_ID);

    expect(localStorage.getItem('backlog-item-draft:chatroom-a')).toBeNull();
    expect(readBacklogDraft(CHATROOM_ID)).toBeNull();
  });

  it('keeps one key per chatroom', () => {
    saveBacklogDraft('chatroom-a', 'Text A');
    saveBacklogDraft('chatroom-b', 'Text B');

    expect(readBacklogDraft('chatroom-a')).toBe('Text A');
    expect(readBacklogDraft('chatroom-b')).toBe('Text B');
  });

  it('never reads a message-composer draft', () => {
    localStorage.setItem(
      'chatroom-draft:chatroom-a',
      JSON.stringify({ content: 'Composer draft', updatedAt: Date.now() })
    );

    expect(readBacklogDraft(CHATROOM_ID)).toBeNull();
  });

  it('never writes under the chatroom-draft: prefix', () => {
    saveBacklogDraft(CHATROOM_ID, 'Backlog text');

    expect(localStorage.getItem('chatroom-draft:chatroom-a')).toBeNull();
    expect(Object.keys(localStorage)).toEqual(['backlog-item-draft:chatroom-a']);
  });

  it('does not throw when localStorage.setItem throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    expect(() => saveBacklogDraft(CHATROOM_ID, 'Text')).not.toThrow();
  });

  it('does not throw when localStorage.getItem throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });

    expect(readBacklogDraft(CHATROOM_ID)).toBeNull();
  });

  it('does not throw when localStorage.removeItem throws', () => {
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });

    expect(() => clearBacklogDraft(CHATROOM_ID)).not.toThrow();
  });
});
