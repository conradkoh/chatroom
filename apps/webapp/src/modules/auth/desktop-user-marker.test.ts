import { DESKTOP_USER_ID_GLOBAL } from '@workspace/shared/domain/daemon-lifecycle';
import { afterEach, describe, expect, it } from 'vitest';

import { publishDesktopUserId } from './desktop-user-marker';

function readMarker(): unknown {
  return (window as unknown as Record<string, unknown>)[DESKTOP_USER_ID_GLOBAL];
}

afterEach(() => {
  delete (window as unknown as Record<string, unknown>)[DESKTOP_USER_ID_GLOBAL];
});

describe('publishDesktopUserId', () => {
  it('sets the signed-in user id on the window marker', () => {
    publishDesktopUserId('user-1');

    expect(readMarker()).toBe('user-1');
  });

  it('clears the marker when no user is signed in', () => {
    publishDesktopUserId('user-1');
    publishDesktopUserId(null);

    expect(readMarker()).toBeNull();
  });
});
