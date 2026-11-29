/**
 * The loaded breakout row's geometry. `BreakoutRoomListItem` renders it and
 * `BreakoutRoomsLoadingState` reproduces it, because the placeholder must measure the same 49px
 * (48px box + the 1px divider) or the list jumps when the query answers. Kept apart from
 * `breakoutSkeletonClasses.ts` (placeholder fill and motion) so the loaded row never imports
 * skeleton styling. `tests/e2e/specs/downstream/breakout-rooms.spec.ts` pins the resulting height.
 */
export const BREAKOUT_ROW_DIVIDER_CLASS = 'border-b border-chatroom-border';

/** The row's inner box: 48px minimum height with `px-3 py-2`; both text lines truncate inside it. */
export const BREAKOUT_ROW_BOX_CLASS = 'flex min-h-12 min-w-0 flex-1 items-center gap-3 px-3 py-2';
