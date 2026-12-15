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
import { aiGatewayQueryKeys } from '../query-keys';
import type {
  ConnectionAck,
  ConnectionView,
  CreateConnectionInput,
  DeleteConnectionAck,
  DeleteConnectionInput,
  GatewaySnapshot,
  ModelsResult,
  PrecedenceSetAck,
  PrecedenceSetInput,
  RenameConnectionInput,
  ReplaceConnectionKeyInput,
  SetConnectionEnabledInput,
} from '../schemas';

export function useAiGatewayMutations() {
  const queryClient = useQueryClient();

  const patchConnection = useCallback(
    (connection: ConnectionView) => {
      queryClient.setQueryData<GatewaySnapshot>(aiGatewayQueryKeys.snapshot, (old) => {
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
    async (input: CreateConnectionInput): Promise<ConnectionAck> => {
      const ack = await createAiGatewayConnection(input);
      if (ack.ok) patchConnection(ack.data);
      return ack;
    },
    [patchConnection]
  );

  const renameConnection = useCallback(
    async (input: RenameConnectionInput): Promise<ConnectionAck> => {
      const ack = await renameAiGatewayConnection(input);
      if (ack.ok) patchConnection(ack.data);
      return ack;
    },
    [patchConnection]
  );

  const replaceConnectionKey = useCallback(
    async (input: ReplaceConnectionKeyInput): Promise<ConnectionAck> => {
      const ack = await replaceAiGatewayConnectionKey(input);
      if (ack.ok) patchConnection(ack.data);
      return ack;
    },
    [patchConnection]
  );

  const setConnectionEnabled = useCallback(
    async (input: SetConnectionEnabledInput): Promise<ConnectionAck> => {
      const ack = await setAiGatewayConnectionEnabled(input);
      if (ack.ok) patchConnection(ack.data);
      return ack;
    },
    [patchConnection]
  );

  const deleteConnection = useCallback(
    async (input: DeleteConnectionInput): Promise<DeleteConnectionAck> => {
      const ack = await deleteAiGatewayConnection(input);
      if (ack.ok) {
        queryClient.setQueryData<GatewaySnapshot>(aiGatewayQueryKeys.snapshot, (old) => {
          if (!old) return old;
          return {
            ...old,
            connections: old.connections.filter((entry) => entry.id !== input.id),
            statuses: old.statuses.filter((entry) => entry.connectionId !== input.id),
          };
        });
        void queryClient.invalidateQueries({ queryKey: aiGatewayQueryKeys.models });
      }
      return ack;
    },
    [queryClient]
  );

  const setPrecedence = useCallback(
    async (input: PrecedenceSetInput): Promise<PrecedenceSetAck> => {
      const ack = await setAiGatewayPrecedence(input);
      if (ack.ok) {
        queryClient.setQueryData<ModelsResult>(aiGatewayQueryKeys.models, (old) => {
          if (!old) return old;
          return {
            ...old,
            models: old.models.map((model) =>
              model.baseModel === ack.data.model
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
