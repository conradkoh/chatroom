/**
 * Breakout placeholder styling. `bg-muted` is unusable on the panel surface: #f5f5f5 on #f5f5f5
 * in light mode, #262626 on #09090b in dark mode. `chatroom-text-muted` at 30% reads as structure
 * at the `animate-pulse` peak (≈1.44:1 light, ≈1.35:1 dark) while staying far below real text
 * contrast; the trough halves its opacity to an effective ≈1.19:1 / ≈1.13:1, which still holds the
 * row shape but no longer carries text-level contrast. Deliberately scoped to the breakout feature;
 * the shared `Skeleton` primitive is not repointed.
 */
export const BREAKOUT_SKELETON_BLOCK =
  'rounded-none animate-pulse motion-reduce:animate-none bg-chatroom-text-muted/30';

/** The 150ms pulse steps from `WorkingIndicator.tsx`; each placeholder row copies its own step. */
export const BREAKOUT_SKELETON_ROW_DELAY = [
  '',
  '[animation-delay:150ms]',
  '[animation-delay:300ms]',
] as const;
