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
