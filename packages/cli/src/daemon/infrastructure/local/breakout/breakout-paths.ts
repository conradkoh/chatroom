/**
 * Host paths for breakout rooms.
 *
 * ~/.chatroom/breakout/                      credential store (P5)
 * ~/.chatroom/breakout/rooms/<chatroomId>/   one room
 *   workspace/                               the bind mount (a clone of the parent at HEAD)
 *   runtime.json                             room-scoped session + generation (0600)
 *
 * Pure module: no I/O. `home` is injectable so tests never read the real home directory.
 */

import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

function getBreakoutRootDir(home: string = homedir()): string {
  return join(home, '.chatroom', 'breakout');
}

function getBreakoutRoomsRootDir(home: string = homedir()): string {
  return join(getBreakoutRootDir(home), 'rooms');
}

export function getBreakoutRoomDir(chatroomId: string, home: string = homedir()): string {
  return join(getBreakoutRoomsRootDir(home), chatroomId);
}

export function getBreakoutWorkspaceDir(chatroomId: string, home: string = homedir()): string {
  return join(getBreakoutRoomDir(chatroomId, home), 'workspace');
}

export function getBreakoutRuntimePath(chatroomId: string, home: string = homedir()): string {
  return join(getBreakoutRoomDir(chatroomId, home), 'runtime.json');
}

/** True when `dir` is a descendant of the rooms root (the root itself is not a room). */
export function isUnderBreakoutRoot(dir: string, home: string = homedir()): boolean {
  return resolve(dir).startsWith(resolve(getBreakoutRoomsRootDir(home)) + sep);
}
