import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { fetchAiGatewaySnapshot, subscribeAiGatewayEvents } from '../api';
import type { GatewaySnapshot } from '../types';

const SNAPSHOT_QUERY_KEY = ['aiGateway', 'snapshot'] as const;
const MODELS_QUERY_KEY = ['aiGateway', 'models'] as const;

export function useAiGatewaySnapshot(): {
  snapshot: GatewaySnapshot | undefined;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  isFetching: boolean;
  refetch: () => void;
} {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: SNAPSHOT_QUERY_KEY,
    queryFn: async () => {
      const ack = await fetchAiGatewaySnapshot();
      if (!ack.ok) throw new Error(ack.error.message);
      return ack.data;
    },
    retry: false,
  });

  useEffect(
    () =>
      subscribeAiGatewayEvents({
        onGatewayStatus: () => {
          void queryClient.invalidateQueries({ queryKey: SNAPSHOT_QUERY_KEY });
        },
        onConfigChanged: () => {
          void queryClient.invalidateQueries({ queryKey: SNAPSHOT_QUERY_KEY });
          void queryClient.invalidateQueries({ queryKey: MODELS_QUERY_KEY });
        },
        onConnectionStatus: (view) => {
          queryClient.setQueryData<GatewaySnapshot>(SNAPSHOT_QUERY_KEY, (old) => {
            if (!old) return old;
            const exists = old.statuses.some((status) => status.connectionId === view.connectionId);
            return {
              ...old,
              statuses: exists
                ? old.statuses.map((status) =>
                    status.connectionId === view.connectionId ? view : status
                  )
                : [...old.statuses, view],
            };
          });
        },
        onFailover: (event) => {
          queryClient.setQueryData<GatewaySnapshot>(SNAPSHOT_QUERY_KEY, (old) => {
            if (!old) return old;
            return {
              ...old,
              failoverEvents: [
                event,
                ...old.failoverEvents.filter((entry) => entry.id !== event.id),
              ].slice(0, 100),
            };
          });
        },
      }),
    [queryClient]
  );

  return {
    snapshot: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    isFetching: query.isFetching,
    refetch: () => {
      void query.refetch();
    },
  };
}
