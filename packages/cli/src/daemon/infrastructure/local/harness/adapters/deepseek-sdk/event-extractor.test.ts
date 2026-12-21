import { describe, expect, it } from 'vitest';

import { createDeepseekSdkChunkExtractor } from './event-extractor.js';

describe('createDeepseekSdkChunkExtractor', () => {
  it('maps standard message.part.delta text and reasoning payloads', () => {
    const extract = createDeepseekSdkChunkExtractor();
    expect(
      extract({
        type: 'message.part.delta',
        payload: { messageID: 'msg-1', delta: 'hello', partType: 'text' },
        timestamp: 1,
      })
    ).toEqual({ content: 'hello', messageId: 'msg-1', partType: 'text' });
    expect(
      extract({
        type: 'message.part.delta',
        payload: { messageID: 'msg-1', delta: 'thinking', partType: 'reasoning' },
        timestamp: 1,
      })
    ).toEqual({ content: 'thinking', messageId: 'msg-1', partType: 'reasoning' });
  });

  it('returns null for other events and empty payloads', () => {
    const extract = createDeepseekSdkChunkExtractor();
    expect(extract({ type: 'session.idle', payload: {}, timestamp: 1 })).toBeNull();
    expect(
      extract({
        type: 'message.part.delta',
        payload: { messageID: 'msg-1', delta: '', partType: 'text' },
        timestamp: 1,
      })
    ).toBeNull();
    expect(
      extract({
        type: 'message.part.delta',
        payload: { delta: 'no message id', partType: 'text' },
        timestamp: 1,
      })
    ).toBeNull();
  });
});
