/**
 * Record shape for one task's uncovered-turn ladder streak.
 *
 * The ladder policy lives in `domain/usecase/uncovered-turn-ladder.ts`. The
 * record shape lives here so the shared task state repository can persist it
 * without importing the use case layer.
 */
export interface UncoveredTurnLadderEntry {
  readonly nudgedSessionKey?: string | undefined;
  readonly sessionRestarts: number;
}
