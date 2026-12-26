import { describe, expect, it, vi } from 'vitest';

import { listLogHistory } from './list-log-history.js';

describe('listLogHistory', () => {
  const chatroomId = 'room-a';
  it('uses afterId when supplied', () => {
    const reader = {
      queryAfterId: vi.fn(() => []),
      queryHistory: vi.fn(() => []),
      listSources: () => [],
    };
    listLogHistory(reader, {
      chatroomId,
      afterId: 4,
      source: 'agent',
      fromTimestamp: 100,
      toTimestamp: 200,
    });
    expect(reader.queryAfterId).toHaveBeenCalledWith(
      4,
      500,
      'agent',
      chatroomId,
      undefined,
      undefined,
      100,
      200
    );
    expect(reader.queryHistory).not.toHaveBeenCalled();
  });
  it('uses beforeId and requested limit otherwise', () => {
    const reader = {
      queryAfterId: vi.fn(() => []),
      queryHistory: vi.fn(() => []),
      listSources: () => [],
    };
    listLogHistory(reader, {
      chatroomId,
      beforeId: 9,
      limit: 20,
      fromTimestamp: 100,
      toTimestamp: 200,
    });
    expect(reader.queryHistory).toHaveBeenCalledWith(
      9,
      20,
      undefined,
      chatroomId,
      undefined,
      undefined,
      100,
      200
    );
  });
  it('passes timestamp bounds to queryHistory', () => {
    const reader = {
      queryAfterId: vi.fn(() => []),
      queryHistory: vi.fn(() => []),
      listSources: () => [],
    };
    listLogHistory(reader, { chatroomId, beforeId: 9, fromTimestamp: 100, toTimestamp: 200 });
    expect(reader.queryHistory).toHaveBeenCalledWith(
      9,
      500,
      undefined,
      chatroomId,
      undefined,
      undefined,
      100,
      200
    );
  });
});
