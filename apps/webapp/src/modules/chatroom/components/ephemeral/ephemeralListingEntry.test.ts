import { describe, expect, it } from 'vitest';

import { showEphemeralListingEntry } from './ephemeralListingEntry';

describe('showEphemeralListingEntry', () => {
  it('offers the entry on a main chatroom below the 1024px breakpoint', () => {
    expect(showEphemeralListingEntry({ isDesktopViewport: false, chatroomType: 'main' })).toBe(
      true
    );
  });

  it('hides the entry at 1024px and wider, where the sidebar lists the children', () => {
    expect(showEphemeralListingEntry({ isDesktopViewport: true, chatroomType: 'main' })).toBe(
      false
    );
  });

  it('hides the entry on an ephemeral child, which cannot be a parent', () => {
    expect(showEphemeralListingEntry({ isDesktopViewport: false, chatroomType: 'ephemeral' })).toBe(
      false
    );
  });

  it('treats an absent type as a main chatroom', () => {
    expect(showEphemeralListingEntry({ isDesktopViewport: false, chatroomType: undefined })).toBe(
      true
    );
  });
});
