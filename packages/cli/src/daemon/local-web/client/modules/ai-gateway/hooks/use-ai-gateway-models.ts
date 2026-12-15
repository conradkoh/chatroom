import { useQuery } from '@tanstack/react-query';
import { useRef } from 'react';

import { fetchAiGatewayModels } from '../api';
import { aiGatewayQueryKeys } from '../query-keys';
import type { ModelRoutingView } from '../schemas';

export function useAiGatewayModels(enabled: boolean): {
  models: ModelRoutingView[];
  warning: string | undefined;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  isFetching: boolean;
  refetch: () => void;
} {
  const query = useQuery({
    queryKey: aiGatewayQueryKeys.models,
    queryFn: async () => {
      const ack = await fetchAiGatewayModels();
      if (!ack.ok) throw new Error(ack.error.message);
      return ack.data;
    },
    enabled,
    retry: false,
  });
  const lastErrorMessageRef = useRef<string | null>(null);
  if (query.isError) {
    lastErrorMessageRef.current = query.error?.message ?? 'Failed to load models.';
  }
  if (query.data) lastErrorMessageRef.current = null;
  const retryingError =
    !query.data && lastErrorMessageRef.current !== null && (query.isError || query.isFetching);
  const error: Error | null =
    query.error ??
    (retryingError && lastErrorMessageRef.current ? new Error(lastErrorMessageRef.current) : null);

  return {
    models: query.data?.models ?? [],
    warning: query.data?.warning,
    isLoading: query.isLoading && !retryingError,
    isError: query.isError || retryingError,
    error,
    isFetching: query.isFetching,
    refetch: () => {
      void query.refetch();
    },
  };
}
