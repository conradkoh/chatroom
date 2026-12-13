/**
 * Whether the title menu offers the ephemeral listing entry.
 *
 * The entry exists only below the 1024px listing-sidebar breakpoint, where the
 * hidden sidebar cannot show the children. It also needs a main chatroom: a child
 * cannot be a parent, so its sheet would always be empty and its hint would name
 * a palette row that the palette hides for a child.
 */

import {
  normalizeChatroomType,
  type ChatroomType,
} from '@workspace/backend/src/domain/entities/chatroom';

export interface EphemeralListingEntryInput {
  /** True at 1024px and wider, where the listing sidebar replaces the sheet. */
  isDesktopViewport: boolean;
  /** The open chatroom's stored type. An absent type reads as `main`. */
  chatroomType: ChatroomType | undefined;
}

/** True only on a main chatroom below the listing-sidebar breakpoint. */
export function showEphemeralListingEntry({
  isDesktopViewport,
  chatroomType,
}: EphemeralListingEntryInput): boolean {
  return !isDesktopViewport && normalizeChatroomType(chatroomType) === 'main';
}
