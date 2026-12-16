import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import {
  applyAIGatewayPrecedence,
  checkAIGatewayConnectionKey,
  createAIGatewayConnection,
  deleteAIGatewayConnection,
  renameAIGatewayConnection,
  replaceAIGatewayConnectionKey,
  setAIGatewayConnectionEnabled,
  setAIGatewayPrecedence,
} from '../api';
import { aiGatewayQueryKeys } from '../query-keys';
import type {
  ConnectionAck,
  ConnectionView,
  CreateConnectionInput,
  DeleteConnectionAck,
  DeleteConnectionInput,
  GatewaySnapshot,
  KeyCheckEntryView,
  ModelsResult,
  PrecedenceApplyAck,
  PrecedenceApplyInput,
  PrecedenceSetAck,
  PrecedenceSetInput,
  RenameConnectionInput,
  ReplaceConnectionKeyInput,
  SetConnectionEnabledInput,
} from '../schemas';

import type { SocketAck } from '@/api/types';

export function useAIGatewayMutations() {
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
      const ack = await createAIGatewayConnection(input);
      if (ack.ok) {
        queryClient.setQueryData<GatewaySnapshot>(aiGatewayQueryKeys.snapshot, (old) => {
          if (!old) return old;
          const exists = old.connections.some((entry) => entry.id === ack.data.id);
          return {
            ...old,
            enabled: true,
            connections: exists
              ? old.connections.map((entry) => (entry.id === ack.data.id ? ack.data : entry))
              : [...old.connections, ack.data],
          };
        });
        void queryClient.invalidateQueries({ queryKey: aiGatewayQueryKeys.models });
      }
      return ack;
    },
    [queryClient]
  );

  const renameConnection = useCallback(
    async (input: RenameConnectionInput): Promise<ConnectionAck> => {
      const ack = await renameAIGatewayConnection(input);
      if (ack.ok) patchConnection(ack.data);
      return ack;
    },
    [patchConnection]
  );

  const replaceConnectionKey = useCallback(
    async (input: ReplaceConnectionKeyInput): Promise<ConnectionAck> => {
      const ack = await replaceAIGatewayConnectionKey(input);
      if (ack.ok) {
        queryClient.setQueryData<GatewaySnapshot>(aiGatewayQueryKeys.snapshot, (old) => {
          if (!old) return old;
          const exists = old.connections.some((entry) => entry.id === ack.data.id);
          return {
            ...old,
            connections: exists
              ? old.connections.map((entry) => (entry.id === ack.data.id ? ack.data : entry))
              : [...old.connections, ack.data],
            keyChecks: old.keyChecks.filter((entry) => entry.connectionId !== ack.data.id),
          };
        });
      }
      return ack;
    },
    [queryClient]
  );

  const setConnectionEnabled = useCallback(
    async (input: SetConnectionEnabledInput): Promise<ConnectionAck> => {
      const ack = await setAIGatewayConnectionEnabled(input);
      if (ack.ok) patchConnection(ack.data);
      return ack;
    },
    [patchConnection]
  );

  const deleteConnection = useCallback(
    async (input: DeleteConnectionInput): Promise<DeleteConnectionAck> => {
      const ack = await deleteAIGatewayConnection(input);
      if (ack.ok) {
        queryClient.setQueryData<GatewaySnapshot>(aiGatewayQueryKeys.snapshot, (old) => {
          if (!old) return old;
          const connections = old.connections.filter((entry) => entry.id !== input.id);
          return {
            ...old,
            enabled: connections.length > 0,
            connections,
            statuses: old.statuses.filter((entry) => entry.connectionId !== input.id),
            keyChecks: old.keyChecks.filter((entry) => entry.connectionId !== input.id),
          };
        });
        void queryClient.invalidateQueries({ queryKey: aiGatewayQueryKeys.models });
      }
      return ack;
    },
    [queryClient]
  );

  const checkConnectionKey = useCallback(
    async (input: { id: string }): Promise<SocketAck<KeyCheckEntryView | null>> => {
      const ack = await checkAIGatewayConnectionKey(input);
      if (ack.ok && ack.data) {
        const check = ack.data;
        queryClient.setQueryData<GatewaySnapshot>(aiGatewayQueryKeys.snapshot, (old) => {
          if (!old) return old;
          return {
            ...old,
            keyChecks: [
              ...old.keyChecks.filter((entry) => entry.connectionId !== check.connectionId),
              check,
            ],
          };
        });
      }
      return ack;
    },
    [queryClient]
  );

  const setPrecedence = useCallback(
    async (input: PrecedenceSetInput): Promise<PrecedenceSetAck> => {
      const ack = await setAIGatewayPrecedence(input);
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

  const applyPrecedence = useCallback(
    async (input: PrecedenceApplyInput): Promise<PrecedenceApplyAck> => {
      const ack = await applyAIGatewayPrecedence(input);
      if (ack.ok) {
        const updated = new Set(ack.data.updatedBaseModels);
        queryClient.setQueryData<ModelsResult>(aiGatewayQueryKeys.models, (old) => {
          if (!old) return old;
          return {
            ...old,
            models: old.models.map((model) =>
              updated.has(model.baseModel)
                ? { ...model, connectionIds: [...input.sourceConnectionIds] }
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
    checkConnectionKey,
    setPrecedence,
    applyPrecedence,
  };
}
