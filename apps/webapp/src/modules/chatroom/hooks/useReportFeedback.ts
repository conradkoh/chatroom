import { useCallback } from 'react';

import type { ReportFeedback } from '../utils/describeAgentOperation';

import { useFeedback } from '@/hooks/useFeedback';

/**
 * One inline feedback slot, adapted to the agent-operation report contract.
 * The sidebar row and the ephemeral child row share it so both report the same way.
 */
export function useReportFeedback() {
  const { feedback, show, clear } = useFeedback();
  const report = useCallback<ReportFeedback>(
    (draft) => {
      if (draft === null) clear();
      else show(draft.tone, draft.message, { title: draft.title, items: draft.items });
    },
    [clear, show]
  );

  return { feedback, report, show, clear };
}
