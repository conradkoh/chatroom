/**
 * Breakout placeholder styling. `bg-muted` is unusable on the panel surface: #f5f5f5 on #f5f5f5
 * in light mode, #262626 on #09090b in dark mode. `chatroom-text-muted` at 30% reads as structure
 * in both themes (≈1.44:1 light, ≈1.35:1 dark) while staying far below real text contrast.
 * Deliberately scoped to the breakout feature; the shared `Skeleton` primitive is not repointed.
 */
export const BREAKOUT_SKELETON_BLOCK =
  'rounded-none animate-pulse motion-reduce:animate-none bg-chatroom-text-muted/30';

/** Per-row pulse offset, matching the 150ms steps in `WorkingIndicator.tsx`. */
export const BREAKOUT_SKELETON_ROW_DELAY = [
  '',
  '[animation-delay:150ms]',
  '[animation-delay:300ms]',
] as const;
