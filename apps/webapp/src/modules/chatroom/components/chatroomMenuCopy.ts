/** The normal chatroom menu labels. The sidebar row and the ephemeral child row both read these. */
export const CHATROOM_MENU = {
  markAsRead: 'Mark as Read',
  markAsUnread: 'Mark as Unread',
  rename: 'Rename Chat',
  archive: 'Archive Chat',
  markSensitive: 'Mark as Sensitive',
  clearSensitive: 'Clear Sensitive Mark',
} as const;

/** The one inline failure line for a failed sensitive-mark write. Both row surfaces read it. */
export const CHATROOM_SENSITIVE_FEEDBACK = {
  failed: 'Could not update the sensitive mark. Try again.',
} as const;

/** The one inline failure line for a failed rename. Both row surfaces read it. */
export const CHATROOM_RENAME_FEEDBACK = {
  failed: 'Could not rename the chatroom. Try again.',
} as const;
