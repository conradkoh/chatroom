import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import {
  createAiGatewayConnection,
  deleteAiGatewayConnection,
  renameAiGatewayConnection,
  replaceAiGatewayConnectionKey,
  setAiGatewayConnectionEnabled,
  setAiGatewayPrecedence,
} from '../api';
import type { ConnectionView, GatewaySnapshot, ModelRoutingView } from '../types';

import type { SocketAck } from '@/api/types';

const SNAPSHOT_QUERY_KEY = ['aiGateway', 'snapshot'] as const;
const MODELS_QUERY_KEY = ['aiGateway', 'models'] as const;

type ModelsQueryData = { models: ModelRoutingView[]; warning?: string };

async function safeCall<T>(call: () => Promise<SocketAck<T>>): Promise<SocketAck<T>> {
  try {
    return await call();
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'internal_error',
        message: error instanceof Error ? error.message : 'Request failed',
      },
    };
  }
}

export function useAiGatewayMutations(): {
  createConnection: (input: {
    label: string;
    apiKey: string;
  }) => Promise<SocketAck<ConnectionView>>;
  renameConnection: (input: { id: string; label: string }) => Promise<SocketAck<ConnectionView>>;
  replaceConnectionKey: (input: {
    id: string;
    apiKey: string;
  }) => Promise<SocketAck<ConnectionView>>;
  setConnectionEnabled: (input: {
    id: string;
    enabled: boolean;
  }) => Promise<SocketAck<ConnectionView>>;
  deleteConnection: (input: { id: string }) => Promise<SocketAck<{ deleted: true }>>;
  setPrecedence: (input: {
    model: string;
    connectionIds: string[];
  }) => Promise<SocketAck<{ model: string; connectionIds: string[] }>>;
} {
  const queryClient = useQueryClient();

  const patchConnection = useCallback(
    (connection: ConnectionView) => {
      queryClient.setQueryData<GatewaySnapshot>(SNAPSHOT_QUERY_KEY, (old) => {
        if (!old) return old;
        const exists = old.connections.some((entry) => entry.id === connection.id);
        return {
          ...old,
          connections: exists
            ? old.connections.map((entry) => (entry.id === connection.id ? connection : entry))
            : [...old.connections, connection],
        };
      });
    },
    [queryClient]
  );

  const createConnection = useCallback(
    async (input: { label: string; apiKey: string }): Promise<SocketAck<ConnectionView>> => {
      const ack = await safeCall(() => createAiGatewayConnection(input));
      if (ack.ok) patchConnection(ack.data);
      return ack;
    },
    [patchConnection]
  );

  const renameConnection = useCallback(
    async (input: { id: string; label: string }): Promise<SocketAck<ConnectionView>> => {
      const ack = await safeCall(() => renameAiGatewayConnection(input));
      if (ack.ok) patchConnection(ack.data);
      return ack;
    },
    [patchConnection]
  );

  const replaceConnectionKey = useCallback(
    async (input: { id: string; apiKey: string }): Promise<SocketAck<ConnectionView>> => {
      const ack = await safeCall(() => replaceAiGatewayConnectionKey(input));
      if (ack.ok) patchConnection(ack.data);
      return ack;
    },
    [patchConnection]
  );

  const setConnectionEnabled = useCallback(
    async (input: { id: string; enabled: boolean }): Promise<SocketAck<ConnectionView>> => {
      const ack = await safeCall(() => setAiGatewayConnectionEnabled(input));
      if (ack.ok) patchConnection(ack.data);
      return ack;
    },
    [patchConnection]
  );

  const deleteConnection = useCallback(
    async (input: { id: string }): Promise<SocketAck<{ deleted: true }>> => {
      const ack = await safeCall(() => deleteAiGatewayConnection(input));
      if (ack.ok) {
        queryClient.setQueryData<GatewaySnapshot>(SNAPSHOT_QUERY_KEY, (old) => {
          if (!old) return old;
          return {
            ...old,
            connections: old.connections.filter((entry) => entry.id !== input.id),
            statuses: old.statuses.filter((entry) => entry.connectionId !== input.id),
          };
        });
        void queryClient.invalidateQueries({ queryKey: MODELS_QUERY_KEY });
      }
      return ack;
    },
    [queryClient]
  );

  const setPrecedence = useCallback(
    async (input: {
      model: string;
      connectionIds: string[];
    }): Promise<SocketAck<{ model: string; connectionIds: string[] }>> => {
      const ack = await safeCall(() => setAiGatewayPrecedence(input));
      if (ack.ok) {
        queryClient.setQueryData<ModelsQueryData>(MODELS_QUERY_KEY, (old) => {
          if (!old) return old;
          return {
            ...old,
            models: old.models.map((model) =>
              model.model === ack.data.model
                ? { ...model, connectionIds: ack.data.connectionIds }
                : model
            ),
          };
        });
      }
      return ack;
    },
    [queryClient]
  );

  return {
    createConnection,
    renameConnection,
    replaceConnectionKey,
    setConnectionEnabled,
    deleteConnection,
    setPrecedence,
  };
}
