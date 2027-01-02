/** Defer messages-composer focus until MessageInput mounts after chatroom navigation. */

let pending = false;

/** Call before router.push when Cmd+K selects a different chatroom. */
export function requestComposerFocusAfterNavigation(): void {
  pending = true;
}

/**
 * Returns true once, then clears. MessageInput drains the flag on every mount
 * and ignores the return value; mount focus no longer depends on it. The flag
 * remains as a recorded navigation request for callers and their tests.
 */
export function takePendingComposerFocus(): boolean {
  if (!pending) return false;
  pending = false;
  return true;
}

/** Test helper only. */
export function resetPendingComposerFocusForTests(): void {
  pending = false;
}
