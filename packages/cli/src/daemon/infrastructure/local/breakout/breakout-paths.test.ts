import { join, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  getBreakoutRoomDir,
  getBreakoutRuntimePath,
  getBreakoutWorkspaceDir,
  isUnderBreakoutRoot,
} from './breakout-paths.js';

const HOME = join(sep, 'home', 'u');

describe('breakout paths', () => {
  it('lays out one room under ~/.chatroom/breakout/rooms/<chatroomId>', () => {
    expect(getBreakoutRoomDir('room1', HOME)).toBe(
      join(HOME, '.chatroom', 'breakout', 'rooms', 'room1')
    );
    expect(getBreakoutWorkspaceDir('room1', HOME)).toBe(
      join(HOME, '.chatroom', 'breakout', 'rooms', 'room1', 'workspace')
    );
    expect(getBreakoutRuntimePath('room1', HOME)).toBe(
      join(HOME, '.chatroom', 'breakout', 'rooms', 'room1', 'runtime.json')
    );
  });

  it('treats a room workspace as under the breakout root', () => {
    expect(isUnderBreakoutRoot(getBreakoutWorkspaceDir('room1', HOME), HOME)).toBe(true);
  });

  it('does not treat the rooms root itself, or a sibling prefix, as a room', () => {
    expect(isUnderBreakoutRoot(join(HOME, '.chatroom', 'breakout', 'rooms'), HOME)).toBe(false);
    expect(isUnderBreakoutRoot(join(HOME, '.chatroom', 'breakout', 'rooms-evil', 'x'), HOME)).toBe(
      false
    );
  });

  it('does not treat an ordinary project directory as a breakout room', () => {
    expect(isUnderBreakoutRoot(join(HOME, 'project'), HOME)).toBe(false);
  });
});
