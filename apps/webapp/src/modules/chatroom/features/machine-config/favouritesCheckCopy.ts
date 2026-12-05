import type { StartFavoritesCheckFailure } from './hooks/useStartAgentsWithFavorites';
import {
  describeAgentOperation,
  type FeedbackDraft,
  type ReportFeedback,
} from '../../utils/describeAgentOperation';

const REASON: Record<StartFavoritesCheckFailure, string> = {
  timeout: 'The favourites check timed out.',
  error: 'The favourites could not be checked.',
  no_session: 'The favourites could not be checked because this browser session is not ready.',
};

const STARTED_CURRENT = 'Agents started with their current configuration.';
const SENT = 'Your message was sent.';

/** Line under the composer after a send whose favourites check did not run. */
export function composerCheckFailureLine(failure: StartFavoritesCheckFailure): string {
  return `${REASON[failure]} ${SENT} ${STARTED_CURRENT}`;
}

/** Line in the start-control feedback slot after a start whose favourites check did not run. */
// fallow-ignore-next-line unused-export
export function startControlCheckFailureLine(failure: StartFavoritesCheckFailure): string {
  return `${REASON[failure]} ${STARTED_CURRENT}`;
}

/** Append the check warning to an existing start report, or create a warning report. */
// fallow-ignore-next-line unused-export
export function withCheckFailure(
  draft: FeedbackDraft | null,
  failure: StartFavoritesCheckFailure | undefined,
  line: string
): FeedbackDraft | null {
  if (!failure) return draft;
  if (!draft) return { tone: 'warning', message: line };
  return { ...draft, items: [...(draft.items ?? []), line] };
}

/** Run a start action and report its result with any check warning. */
export async function runStartAndReport(
  start: () => Promise<
    Parameters<typeof describeAgentOperation>[0] & {
      startReport?: Parameters<typeof describeAgentOperation>[3];
    }
  >,
  appliedCount: number,
  report: ReportFeedback,
  failure: StartFavoritesCheckFailure | undefined
): Promise<void> {
  try {
    const result = await start();
    const draft = describeAgentOperation(result, 'start', appliedCount, result.startReport);
    report(
      failure ? withCheckFailure(draft, failure, startControlCheckFailureLine(failure)) : draft
    );
  } catch (error) {
    report({
      tone: 'error',
      message: error instanceof Error ? error.message : 'Failed to start agents',
    });
  }
}
