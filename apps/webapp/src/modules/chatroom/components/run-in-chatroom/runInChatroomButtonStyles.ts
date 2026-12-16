/**
 * The footer button classes the Run in Chatroom surfaces share.
 *
 * The picker, the setup progress and the item modal all use the same two
 * controls, so one change keeps them visually identical.
 */

export const RUN_PRIMARY_BUTTON =
  'flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide border-2 border-transparent bg-chatroom-accent text-chatroom-bg-primary transition-all duration-100 disabled:opacity-50 disabled:cursor-not-allowed';

export const RUN_SECONDARY_BUTTON =
  'flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide border-2 border-chatroom-border text-chatroom-text-secondary hover:bg-chatroom-bg-hover hover:border-chatroom-border-strong hover:text-chatroom-text-primary transition-all duration-100 disabled:opacity-50 disabled:cursor-not-allowed';

export const RUN_PICKER_CANCEL_BUTTON = `${RUN_SECONDARY_BUTTON} focus-visible:border-chatroom-accent focus-visible:bg-chatroom-bg-hover focus-visible:outline-none`;

export const RUN_CHILD_RUN_BUTTON =
  'flex items-center gap-1 border-2 border-chatroom-accent px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-chatroom-text-primary transition-all duration-100 hover:bg-chatroom-bg-hover focus-visible:border-chatroom-accent focus-visible:bg-chatroom-bg-hover focus-visible:outline-none disabled:cursor-not-allowed disabled:border-chatroom-border disabled:text-chatroom-text-muted disabled:hover:bg-transparent';

/** The picker's primary action: 64 px minimum height at every width. */
export const RUN_NEW_CHATROOM_BUTTON =
  'flex min-h-16 w-full items-center gap-3 border-2 border-transparent bg-chatroom-accent px-4 py-3 text-left text-chatroom-text-on-accent transition-all duration-100 hover:bg-chatroom-accent/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chatroom-accent focus-visible:ring-offset-2 focus-visible:ring-offset-chatroom-bg-primary disabled:cursor-not-allowed disabled:border-chatroom-border disabled:bg-chatroom-bg-tertiary disabled:text-chatroom-text-muted disabled:hover:bg-chatroom-bg-tertiary';
