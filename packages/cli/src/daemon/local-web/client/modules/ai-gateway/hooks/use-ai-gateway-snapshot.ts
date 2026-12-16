import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { fetchAIGatewaySnapshot, subscribeAIGatewayEvents } from '../api';
import { aiGatewayQueryKeys } from '../query-keys';
import type { GatewaySnapshot } from '../schemas';

export function useAIGatewaySnapshot(): {
  snapshot: GatewaySnapshot | undefined;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  isFetching: boolean;
  refetch: () => void;
} {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: aiGatewayQueryKeys.snapshot,
    queryFn: async () => {
      const ack = await fetchAIGatewaySnapshot();
      if (!ack.ok) throw new Error(ack.error.message);
      return ack.data;
    },
    retry: false,
  });

  useEffect(
    () =>
      subscribeAIGatewayEvents({
        onGatewayStatus: () => {
          void queryClient.invalidateQueries({ queryKey: aiGatewayQueryKeys.snapshot });
        },
        onConfigChanged: () => {
          void queryClient.invalidateQueries({ queryKey: aiGatewayQueryKeys.snapshot });
          void queryClient.invalidateQueries({ queryKey: aiGatewayQueryKeys.models });
        },
        onConnectionStatus: (view) => {
          queryClient.setQueryData<GatewaySnapshot>(aiGatewayQueryKeys.snapshot, (old) => {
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
          queryClient.setQueryData<GatewaySnapshot>(aiGatewayQueryKeys.snapshot, (old) => {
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
        onTraffic: ({ summary, entry }) => {
          queryClient.setQueryData<GatewaySnapshot>(aiGatewayQueryKeys.snapshot, (old) => {
            if (!old) return old;
            return {
              ...old,
              traffic: {
                summary,
                recent: [entry, ...old.traffic.recent.filter((item) => item.id !== entry.id)].slice(
                  0,
                  100
                ),
              },
            };
          });
        },
        onKeyRotation: ({ total, event }) => {
          queryClient.setQueryData<GatewaySnapshot>(aiGatewayQueryKeys.snapshot, (old) => {
            if (!old) return old;
            return {
              ...old,
              keyRotations: {
                total,
                recent: [
                  event,
                  ...old.keyRotations.recent.filter((entry) => entry.id !== event.id),
                ].slice(0, 100),
              },
            };
          });
        },
        onKeyCheck: ({ connectionId, check }) => {
          queryClient.setQueryData<GatewaySnapshot>(aiGatewayQueryKeys.snapshot, (old) => {
            if (!old) return old;
            if (!old.connections.some((connection) => connection.id === connectionId)) return old;
            return {
              ...old,
              keyChecks: check
                ? [...old.keyChecks.filter((entry) => entry.connectionId !== connectionId), check]
                : old.keyChecks.filter((entry) => entry.connectionId !== connectionId),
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
