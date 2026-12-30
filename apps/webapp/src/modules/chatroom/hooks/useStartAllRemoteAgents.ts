'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useCallback, useState } from 'react';

import { useChatroomAgentOperations } from './useChatroomAgentOperations';
import { describeAgentOperation, type ReportFeedback } from '../utils/describeAgentOperation';

import { describeError } from '@/lib/errors';

export interface UseStartAllRemoteAgentsOptions {
  chatroomId: string;
  /** The agent-panel slot, used by the agents-sidebar play control. */
  onSidebarFeedback: ReportFeedback;
  /** The persistent dashboard strip, used by the command palette. */
  onPaletteFeedback: ReportFeedback;
}

/**
 * Start-all for one chatroom, with two entry points that both start every agent
 * with its last configuration immediately:
 * - `startAllFromPalette`: the command palette, reporting in the dashboard strip.
 * - `startAllFromAgentsSidebar`: the agents-sidebar play control, reporting beside the control.
 */
export function useStartAllRemoteAgents({
  chatroomId,
  onSidebarFeedback,
  onPaletteFeedback,
}: UseStartAllRemoteAgentsOptions) {
  const { startAgents } = useChatroomAgentOperations();
  const [isStartingAll, setIsStartingAll] = useState(false);

  const runStartAll = useCallback(
    async (report: ReportFeedback) => {
      report(null);
      setIsStartingAll(true);
      try {
        const result = await startAgents(chatroomId as Id<'chatroom_rooms'>);
        report(describeAgentOperation(result, 'start', 0, result.startReport));
      } catch (error) {
        report({
          tone: 'error',
          message: describeError(error, { fallback: 'Failed to start agents' }).message,
        });
      } finally {
        setIsStartingAll(false);
      }
    },
    [chatroomId, startAgents]
  );

  const startAllFromPalette = useCallback(
    () => runStartAll(onPaletteFeedback),
    [onPaletteFeedback, runStartAll]
  );

  const startAllFromAgentsSidebar = useCallback(
    () => runStartAll(onSidebarFeedback),
    [onSidebarFeedback, runStartAll]
  );

  return {
    startAllFromPalette,
    startAllFromAgentsSidebar,
    /** True while any start-all is in flight. */
    isBusy: isStartingAll,
  };
}
