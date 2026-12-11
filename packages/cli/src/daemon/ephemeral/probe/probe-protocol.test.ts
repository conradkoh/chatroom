import { describe, expect, it } from 'vitest';

import { parseProbeResponse } from './probe-protocol.js';

describe('parseProbeResponse', () => {
  it('reads the last non-empty line so an earlier banner cannot break the handshake', () => {
    const stdout =
      'the CLI is starting\n\n{"v":1,"credential":"abc","version":"1.0.0","pong":true}\n';
    expect(parseProbeResponse(stdout)).toEqual({
      v: 1,
      credential: 'abc',
      version: '1.0.0',
      pong: true,
    });
  });

  it('keeps a reported error and no credential', () => {
    expect(parseProbeResponse('{"v":1,"error":"credential-unreadable"}\n')).toEqual({
      v: 1,
      error: 'credential-unreadable',
    });
  });

  it('rejects empty output', () => {
    expect(() => parseProbeResponse('  \n \n')).toThrow(/no output/);
  });

  it('rejects a line that is not JSON', () => {
    expect(() => parseProbeResponse('not json\n')).toThrow(/not valid JSON/);
  });

  it('rejects another protocol version', () => {
    expect(() => parseProbeResponse('{"v":2,"pong":true}\n')).toThrow(/protocol version 1/);
  });

  it('rejects an empty credential because it cannot prove identity', () => {
    expect(() => parseProbeResponse('{"v":1,"credential":"","pong":true}\n')).toThrow(
      /protocol version 1/
    );
  });
});
