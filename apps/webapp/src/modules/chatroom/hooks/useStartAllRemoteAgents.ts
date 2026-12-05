'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useCallback, useState } from 'react';

import { useChatroomAgentOperations, type AssignmentToken } from './useChatroomAgentOperations';
import {
  runStartAndReport,
  startControlCheckFailureLine,
  withCheckFailure,
} from '../features/machine-config/favouritesCheckCopy';
import {
  useStartAgentsWithFavorites,
  type StartFavoritesCheckFailure,
} from '../features/machine-config/hooks/useStartAgentsWithFavorites';
import type { ReportFeedback } from '../utils/describeAgentOperation';

export interface UseStartAllRemoteAgentsOptions {
  chatroomId: string;
  /** The agent-panel slot, used by the sidebar start and its favourites flow. */
  onSidebarFeedback: ReportFeedback;
  /** The persistent dashboard strip, used by the command palette. */
  onPaletteFeedback: ReportFeedback;
}

interface RunStartAllInput {
  appliedCount: number;
  expectedTeam?: AssignmentToken;
  checkFailure?: StartFavoritesCheckFailure;
  report: ReportFeedback;
}

/**
 * Start-all for one chatroom, with two entry points:
 * - `startAllFromPalette`: the command palette. Starts every agent with its last configuration; never prompts.
 * - `requestStartAllFromAgentsSidebar`: the agents-sidebar play control. Runs the favourites check first; may prompt.
 * Both end in the same start + feedback body (`runStartAll`), but report beside their own control.
 */
export function useStartAllRemoteAgents({
  chatroomId,
  onSidebarFeedback,
  onPaletteFeedback,
}: UseStartAllRemoteAgentsOptions) {
  const { startAgents } = useChatroomAgentOperations();
  const [isStartingAll, setIsStartingAll] = useState(false);

  const runStartAll = useCallback(
    // fallow-ignore-next-line complexity
    async ({ appliedCount, expectedTeam, checkFailure, report }: RunStartAllInput) => {
      report(null);
      setIsStartingAll(true);
      try {
        await runStartAndReport(
          () => startAgents(chatroomId as Id<'chatroom_rooms'>, expectedTeam),
          appliedCount,
          report,
          checkFailure,
          (draft, failure) =>
            failure
              ? withCheckFailure(draft, failure, startControlCheckFailureLine(failure))
              : draft
        );
      } catch (error) {
        report({
          tone: 'error',
          message: error instanceof Error ? error.message : 'Failed to start agents',
        });
      } finally {
        setIsStartingAll(false);
      }
    },
    [chatroomId, startAgents]
  );

  const startFlow = useStartAgentsWithFavorites({
    chatroomId,
    onAttemptStart: () => onSidebarFeedback(null),
    start: (info) =>
      runStartAll({
        appliedCount: info.appliedCount,
        ...(info.expectedTeam === undefined ? {} : { expectedTeam: info.expectedTeam }),
        ...(info.checkFailure === undefined ? {} : { checkFailure: info.checkFailure }),
        report: onSidebarFeedback,
      }),
  });

  const startAllFromPalette = useCallback(
    () => runStartAll({ appliedCount: 0, report: onPaletteFeedback }),
    [onPaletteFeedback, runStartAll]
  );

  return {
    startAllFromPalette,
    requestStartAllFromAgentsSidebar: startFlow.requestStart,
    /** True while any start-all is in flight: palette start, or the sidebar check, apply or start. */
    isBusy: isStartingAll || startFlow.isBusy,
    dialogProps: startFlow.dialogProps,
  };
}
