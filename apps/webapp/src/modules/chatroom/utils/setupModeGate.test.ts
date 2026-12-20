import { describe, expect, it } from 'vitest';

import { isMainSetupMode } from './setupModeGate';

describe('isMainSetupMode', () => {
  it('keeps the manual setup checklist off every ephemeral child', () => {
    for (const allMembersJoined of [false, true]) {
      for (const hasHistory of [false, true, undefined]) {
        expect(isMainSetupMode({ chatroomType: 'ephemeral', allMembersJoined, hasHistory })).toBe(
          false
        );
      }
    }
  });

  it('applies the checklist to a new main chatroom with an explicit or absent type', () => {
    expect(
      isMainSetupMode({ chatroomType: 'main', allMembersJoined: false, hasHistory: false })
    ).toBe(true);
    expect(
      isMainSetupMode({ chatroomType: undefined, allMembersJoined: false, hasHistory: false })
    ).toBe(true);
  });

  it('does not treat unknown history as a new main chatroom', () => {
    expect(
      isMainSetupMode({ chatroomType: 'main', allMembersJoined: false, hasHistory: undefined })
    ).toBe(false);
    expect(
      isMainSetupMode({ chatroomType: undefined, allMembersJoined: false, hasHistory: undefined })
    ).toBe(false);
  });

  it('turns the checklist off once every member joined or the room has history', () => {
    expect(
      isMainSetupMode({ chatroomType: 'main', allMembersJoined: true, hasHistory: false })
    ).toBe(false);
    expect(
      isMainSetupMode({ chatroomType: 'main', allMembersJoined: false, hasHistory: true })
    ).toBe(false);
    expect(
      isMainSetupMode({ chatroomType: undefined, allMembersJoined: true, hasHistory: true })
    ).toBe(false);
  });
});
