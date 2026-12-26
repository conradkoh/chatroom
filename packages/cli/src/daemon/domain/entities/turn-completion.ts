/** Terminal states for one provider turn. Process lifetime is tracked separately. */
export type TurnCompletionStatus =
  'completed' | 'failed' | 'aborted' | 'timed_out' | 'process_exited';

/** Terminal result of one provider turn, normalized before the process manager publishes it. */
export interface TurnCompletionResult {
  readonly turnId: string;
  readonly status: TurnCompletionStatus;
  /** Provider/transport observation that caused the terminal decision. */
  readonly source: string;
  readonly providerTurnId?: string | undefined;
  readonly error?: string | undefined;
}
