'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { FunctionReturnType } from 'convex/server';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { useCallback } from 'react';

type FavoritePlan = FunctionReturnType<typeof api.agents.getAgentFavoritePlan>;
/** The active assignment token a start is allowed to run against. */
export type AssignmentToken = NonNullable<FavoritePlan['activeTeam']>;

/** Chatroom-wide lifecycle actions for all agents across its active workspaces. */
export function useChatroomAgentOperations() {
  const requestOperation = useSessionMutation(api.agents.requestChatroomAgentOperation);

  const startAgents = useCallback(
    (chatroomId: Id<'chatroom_rooms'>, expectedTeam?: AssignmentToken) =>
      requestOperation({
        chatroomId,
        operation: 'start',
        ...(expectedTeam === undefined ? {} : { expectedTeam }),
      }),
    [requestOperation]
  );
  const stopAgents = useCallback(
    (chatroomId: Id<'chatroom_rooms'>) => requestOperation({ chatroomId, operation: 'stop' }),
    [requestOperation]
  );
  const restartAgents = useCallback(
    (chatroomId: Id<'chatroom_rooms'>) => requestOperation({ chatroomId, operation: 'restart' }),
    [requestOperation]
  );

  return { startAgents, stopAgents, restartAgents };
}
