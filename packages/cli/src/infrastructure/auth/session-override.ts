/**
 * Process-local session override for the breakout command surface.
 *
 * A breakout container has no `~/.chatroom/auth.jsonc`; the host daemon puts
 * the room-scoped session in the exec env and the breakout binding installs it
 * here before the command action runs. The override never touches disk and is
 * never set by a main-surface command.
 */

let sessionOverride: string | null = null;

export function setSessionOverride(sessionId: string): void {
  sessionOverride = sessionId;
}

export function getSessionOverride(): string | null {
  return sessionOverride;
}
