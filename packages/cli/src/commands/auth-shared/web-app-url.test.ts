/**
 * Shared webapp URL resolution for browser-facing auth commands.
 *
 * Both `chatroom auth login` and `chatroom auth login-url` send a browser to
 * the webapp, so these cases pin the production and local rules in one place.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getWebAppUrl } from './web-app-url.js';
import { getConvexUrl } from '../../infrastructure/convex/client.js';

vi.mock('../../infrastructure/convex/client.js', () => ({
  getConvexUrl: vi.fn().mockReturnValue('http://localhost:3210'),
}));

function createDeps(env: Record<string, string | undefined>, exit = vi.fn()) {
  return { process: { env, exit } };
}

let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getConvexUrl).mockReturnValue('http://localhost:3210');
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('getWebAppUrl', () => {
  it('returns the production webapp for the production Convex URL', () => {
    vi.mocked(getConvexUrl).mockReturnValue('https://chatroom-cloud.duskfare.com');
    const deps = createDeps({});

    expect(getWebAppUrl(deps)).toBe('https://chatroom.duskfare.com');
  });

  it('returns CHATROOM_WEB_URL for a non-production Convex URL', () => {
    const deps = createDeps({ CHATROOM_WEB_URL: 'http://my-dev:4000' });

    expect(getWebAppUrl(deps)).toBe('http://my-dev:4000');
  });

  it('exits with the guidance when a non-production backend has no CHATROOM_WEB_URL', () => {
    const deps = createDeps({});

    expect(getWebAppUrl(deps)).toBe('');

    expect(deps.process.exit).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalled();
    expect(errorSpy.mock.calls.flat().join('\n')).toContain('CHATROOM_WEB_URL Required');
  });
});
