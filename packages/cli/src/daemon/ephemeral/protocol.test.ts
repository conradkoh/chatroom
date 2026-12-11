import { describe, expect, it } from 'vitest';

import type { FleetRequest } from './protocol.js';
import {
  MAX_LINE_BYTES,
  decodeRequest,
  decodeResponse,
  encodeLine,
  parseFleetResult,
  shortIdOf,
} from './protocol.js';

describe('fleet protocol', () => {
  it('round-trips a request', () => {
    const request: FleetRequest = {
      v: 2,
      id: 'r-1',
      op: 'ping',
      args: { machineId: 'abc' },
    };
    expect(decodeRequest(encodeLine(request))).toEqual(request);
  });

  it('round-trips a success response', () => {
    const response = { v: 2 as const, id: 'r-1', ok: true as const, result: { version: '1.0.0' } };
    expect(decodeResponse(encodeLine(response))).toEqual(response);
  });

  it('round-trips an error response with a hint', () => {
    const response = {
      v: 2 as const,
      id: 'r-1',
      ok: false as const,
      error: { cause: 'unknown-machine' as const, message: 'No match', hint: 'Run list' },
    };
    expect(decodeResponse(encodeLine(response))).toEqual(response);
  });

  it('names the protocol version in a mismatch', () => {
    expect(() => decodeRequest('{"v":1,"id":"r-1","op":"list","args":{}}')).toThrow(
      /version mismatch: this CLI speaks version 2 and the other end sent version 1/
    );
  });

  it('rejects a response from another protocol version', () => {
    expect(() => decodeResponse('{"v":1,"id":"r-1","ok":true,"result":{}}')).toThrow(
      /version mismatch/
    );
  });

  it('rejects an unknown operation', () => {
    expect(() => decodeRequest('{"v":2,"id":"r-1","op":"explode","args":{}}')).toThrow(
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

  it('rejects a create type other than docker at the boundary', () => {
    expect(() =>
      decodeRequest('{"v":2,"id":"r-1","op":"create","args":{"type":"podman"}}')
    ).toThrow(/Invalid fleet request/);
  });

  it('rejects ping and delete without a machine id', () => {
    expect(() => decodeRequest('{"v":2,"id":"r-1","op":"ping","args":{}}')).toThrow(
      /Invalid fleet request/
    );
    expect(() => decodeRequest('{"v":2,"id":"r-1","op":"delete","args":{"machineId":""}}')).toThrow(
      /Invalid fleet request/
    );
  });

  it('rejects an unknown argument key', () => {
    expect(() => decodeRequest('{"v":2,"id":"r-1","op":"list","args":{"all":true}}')).toThrow(
      /Invalid fleet request/
    );
  });

  it('rejects a cause outside the known set', () => {
    expect(() =>
      decodeResponse('{"v":2,"id":"r-1","ok":false,"error":{"cause":"explode","message":"x"}}')
    ).toThrow(/Invalid fleet response/);
  });
});

describe('parseFleetResult', () => {
  const view = {
    machineId: '0123456789ab',
    runtimeId: '0123456789abcdef',
    type: 'docker' as const,
    state: 'running' as const,
    image: 'chatroom-ephemeral:1.0.0',
    createdAt: '2026-01-01T00:00:00.000Z',
    channel: '/home/me/.chatroom/fleet/fleet.sock',
  };

  it('parses a list result for the list operation', () => {
    expect(parseFleetResult('list', [view])).toEqual([view]);
  });

  it('rejects a result that does not match the operation', () => {
    expect(() => parseFleetResult('create', { machineId: 'only-an-id' })).toThrow(
      /Invalid fleet create result/
    );
  });

  it('rejects a state outside the state union', () => {
    expect(() => parseFleetResult('list', [{ ...view, state: 'paused' }])).toThrow(
      /Invalid fleet list result/
    );
  });
});
