/**
 * Shared style for the chatroom header icon buttons.
 * `select-none` and `[-webkit-touch-callout:none]` stop native text selection
 * and the iOS callout while a finger holds the button.
 */
export const headerIconButtonClassName =
  'bg-transparent text-chatroom-text-secondary w-8 h-8 flex items-center justify-center cursor-pointer transition-all duration-100 select-none [-webkit-touch-callout:none] hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary outline-none focus:outline-none focus-visible:outline-none';
