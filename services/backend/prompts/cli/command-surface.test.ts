import { describe, expect, test } from 'vitest';

import { getCliInvocation } from './command-surface';
import { getConfig } from '../config/index';

const LOCAL_CONVEX_URL = 'http://127.0.0.1:3210';

describe('getCliInvocation', () => {
  test('returns the bare invocation when no URL is given', () => {
    expect(getCliInvocation(undefined)).toBe('chatroom');
  });

  test('carries the env prefix for a local URL', () => {
    expect(getCliInvocation(LOCAL_CONVEX_URL)).toBe(
      `CHATROOM_CONVEX_URL=${LOCAL_CONVEX_URL} chatroom`
    );
  });

  test('omits the env prefix for the production URL', () => {
    expect(getCliInvocation(getConfig().getConvexURL())).toBe('chatroom');
  });
});
