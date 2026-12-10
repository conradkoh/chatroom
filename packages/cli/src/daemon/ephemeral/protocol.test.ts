import { describe, expect, it } from 'vitest';

import type { FleetRequest } from './protocol.js';
import {
  MAX_LINE_BYTES,
  decodeLine,
  decodeRequest,
  decodeResponse,
  encodeLine,
  shortIdOf,
} from './protocol.js';

describe('fleet protocol', () => {
  it('round-trips a request', () => {
    const request: FleetRequest = {
      v: 1,
      id: 'r-1',
      op: 'ping',
      args: { containerId: 'abc' },
    };
    expect(decodeRequest(encodeLine(request))).toEqual(request);
  });

  it('round-trips a success response', () => {
    const response = { v: 1 as const, id: 'r-1', ok: true as const, result: { version: '1.0.0' } };
    expect(decodeResponse(encodeLine(response))).toEqual(response);
  });

  it('round-trips an error response with a hint', () => {
    const response = {
      v: 1 as const,
      id: 'r-1',
      ok: false as const,
      error: { cause: 'unknown-container' as const, message: 'No match', hint: 'Run list' },
    };
    expect(decodeResponse(encodeLine(response))).toEqual(response);
  });

  it('discriminates a request from a response', () => {
    expect(decodeLine('{"v":1,"id":"r-1","op":"list","args":{}}')).toMatchObject({ op: 'list' });
    expect(decodeLine('{"v":1,"id":"r-1","ok":true,"result":[]}')).toMatchObject({ ok: true });
  });

  it('rejects an unsupported version', () => {
    expect(() => decodeRequest('{"v":2,"id":"r-1","op":"list","args":{}}')).toThrow(
      /Invalid fleet request/
    );
  });

  it('rejects an unknown operation', () => {
    expect(() => decodeRequest('{"v":1,"id":"r-1","op":"explode","args":{}}')).toThrow(
      /Invalid fleet request/
    );
  });

  it('rejects invalid JSON and empty lines', () => {
    expect(() => decodeRequest('not json')).toThrow(/not valid JSON/);
    expect(() => decodeRequest('   ')).toThrow(/empty/);
  });

  it('rejects a line above the size cap', () => {
    const huge = 'x'.repeat(MAX_LINE_BYTES + 1);
    expect(() => decodeRequest(huge)).toThrow(/exceeds/);
  });

  it('returns the first 12 characters as the short id', () => {
    expect(shortIdOf('0123456789abcdef')).toBe('0123456789ab');
    expect(shortIdOf('short')).toBe('short');
  });
});
