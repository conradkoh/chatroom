import { describe, expect, it } from 'vitest';

import { planContainerConvexUrl } from './container-url.js';
import { FleetCauseError } from '../../daemon/ephemeral/runtime/errors.js';

function failure(hostUrl: string): FleetCauseError {
  try {
    planContainerConvexUrl(hostUrl);
  } catch (error) {
    expect(error).toBeInstanceOf(FleetCauseError);
    return error as FleetCauseError;
  }
  throw new Error('Expected the URL to fail');
}

describe('planContainerConvexUrl', () => {
  it('maps a 127.0.0.1 address and keeps the port', () => {
    expect(planContainerConvexUrl('http://127.0.0.1:3210')).toEqual({
      hostUrl: 'http://127.0.0.1:3210',
      containerUrl: 'http://host.docker.internal:3210',
      mapped: true,
    });
  });

  it('maps localhost and IPv6 loopback addresses', () => {
    expect(planContainerConvexUrl('http://localhost:3210').containerUrl).toBe(
      'http://host.docker.internal:3210'
    );
    expect(planContainerConvexUrl('http://[::1]:3210').containerUrl).toBe(
      'http://host.docker.internal:3210'
    );
  });

  it('keeps a hosted URL unchanged', () => {
    expect(planContainerConvexUrl('https://chatroom-cloud.duskfare.com')).toEqual({
      hostUrl: 'https://chatroom-cloud.duskfare.com',
      containerUrl: 'https://chatroom-cloud.duskfare.com',
      mapped: false,
    });
  });

  it('keeps a path and query when it maps a loopback address', () => {
    expect(planContainerConvexUrl('http://127.0.0.1:3210/api?x=1').containerUrl).toBe(
      'http://host.docker.internal:3210/api?x=1'
    );
  });

  it('fails an unparsable URL with one actionable message', () => {
    const error = failure('not a url');
    expect(error.cause).toBe('backend-unavailable');
    expect(error.message).toContain('CHATROOM_CONVEX_URL');
    expect(error.hints[0]).toContain('CHATROOM_CONVEX_URL');
  });

  it('fails an unsupported scheme', () => {
    const error = failure('ftp://127.0.0.1:3210');
    expect(error.cause).toBe('backend-unavailable');
  });
});
