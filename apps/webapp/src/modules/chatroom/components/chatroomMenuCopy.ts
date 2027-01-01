/**
 * The normal chatroom menu labels. The sidebar row, the title menu, the
 * ephemeral child row, the listing actions menu, the settings action, and
 * both confirmation dialogs read `complete` from here, so the one action
 * label cannot drift between surfaces.
 */
export const CHATROOM_MENU = {
  markAsRead: 'Mark as Read',
  markAsUnread: 'Mark as Unread',
  rename: 'Rename Chat',
  complete: 'Mark as Complete',
  markAsCurrent: 'Mark as Current',
  markSensitive: 'Mark as Sensitive',
  clearSensitive: 'Clear Sensitive Mark',
} as const;

/**
 * The complete menu item keeps the neutral menu text color. Only its CheckCircle
 * icon is red. The title menu, the sidebar row, the ephemeral child row, and the
 * listing actions menu read this class, so the icon look cannot drift.
 */
export const CHATROOM_MENU_COMPLETE_ICON_CLASS_NAME = 'text-chatroom-status-error';

/** The one inline failure line for a failed sensitive-mark write. Both row surfaces read it. */
export const CHATROOM_SENSITIVE_FEEDBACK = {
  failed: 'Could not update the sensitive mark. Try again.',
} as const;

/** The one inline failure line for a failed rename. Both row surfaces read it. */
export const CHATROOM_RENAME_FEEDBACK = {
  failed: 'Could not rename the chatroom. Try again.',
} as const;

/** The one inline failure line for a failed mark-as-current write. Both listing surfaces read it. */
export const CHATROOM_MARK_AS_CURRENT_FEEDBACK = {
  failed: 'Could not mark this chatroom as current. Try again.',
} as const;
