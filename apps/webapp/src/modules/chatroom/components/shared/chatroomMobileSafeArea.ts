import type { CSSProperties } from 'react';

/**
 * Horizontal safe-area padding for mobile chatroom footers on curved-edge
 * screens. The 8 px floor matches the desktop content inset (`px-2`), so mobile
 * content sits at the same inset when no safe area is present.
 * These footers must NOT own the bottom inset — only the bottommost element
 * (`WorkspaceBottomBarShell`) should apply `paddingBottom`.
 */
export function getChatroomMobileFooterHorizontalSafeAreaStyle(mobile: boolean): CSSProperties {
  if (!mobile) return {};

  const safeLeft = 'env(safe-area-inset-left, 0px)';
  const safeRight = 'env(safe-area-inset-right, 0px)';

  return {
    paddingLeft: `max(8px, ${safeLeft})`,
    paddingRight: `max(8px, ${safeRight})`,
  };
}

export type ChatroomMobileFooterSafeAreaOptions = {
  /** When true, omit bottom safe-area (e.g. keyboard open on mobile). */
  suppressBottomInset?: boolean;
};

/** Horizontal + bottom safe-area padding for the bottommost chatroom footer. */
export function getChatroomMobileFooterSafeAreaStyle(
  mobile: boolean,
  options?: ChatroomMobileFooterSafeAreaOptions
): CSSProperties {
  if (!mobile) return {};

  const style: CSSProperties = {
    ...getChatroomMobileFooterHorizontalSafeAreaStyle(mobile),
  };

  if (!options?.suppressBottomInset) {
    style.paddingBottom = 'env(safe-area-inset-bottom, 0px)';
  }

  return style;
}
