import { describe, expect, it } from 'vitest';

import { convexUrlScopeHash } from './url-scope.js';

describe('convexUrlScopeHash', () => {
  // The value names the main daemon PID file and the fleet root. A change to
  // the algorithm strands every existing scoped directory, so pin the observed
  // values from a real host: ~/.chatroom/daemon-baf674e5.pid and
  // ~/.chatroom/daemon-5931b02f.pid.
  it('keeps the observed key for a local backend', () => {
    expect(convexUrlScopeHash('http://127.0.0.1:3210')).toBe('baf674e5');
  });

  it('keeps the observed key for the cloud backend', () => {
    expect(convexUrlScopeHash('https://chatroom-cloud.duskfare.com')).toBe('5931b02f');
  });

  it('gives two backends two keys', () => {
    expect(convexUrlScopeHash('http://127.0.0.1:3210')).not.toBe(
      convexUrlScopeHash('https://chatroom-cloud.duskfare.com')
    );
  });
});
