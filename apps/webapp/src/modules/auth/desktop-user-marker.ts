import { DESKTOP_USER_ID_GLOBAL } from '@workspace/shared/domain/daemon-lifecycle';

declare global {
  interface Window {
    [DESKTOP_USER_ID_GLOBAL]?: string | null;
  }
}

/**
 * Publishes the signed-in user id on the window so the desktop shell can read
 * it with `executeJavaScript` and pass `--owner-user-id` to the CLI.
 */
export function publishDesktopUserId(userId: string | null): void {
  if (typeof window === 'undefined') return;
  window[DESKTOP_USER_ID_GLOBAL] = userId;
}
