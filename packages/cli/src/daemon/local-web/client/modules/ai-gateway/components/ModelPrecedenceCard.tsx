import { useMemo } from 'react';

import type { ConnectionView, ModelRoutingView } from '../types';
import { PrecedenceAddConnectionPopover } from './PrecedenceAddConnectionPopover';
import {
  PrecedenceFeedbackStrip,
  PrecedenceListEditor,
  usePrecedenceOrder,
} from './PrecedenceListEditor';

import type { SocketAck } from '@/api/types';

type Props = {
  model: ModelRoutingView;
  connections: ConnectionView[];
  connectionsById: Map<string, ConnectionView>;
  onSetPrecedence: (input: {
    model: string;
    connectionIds: string[];
  }) => Promise<SocketAck<{ model: string; connectionIds: string[] }>>;
};

export function ModelPrecedenceCard({
  model,
  connections,
  connectionsById,
  onSetPrecedence,
}: Props) {
  const effectiveIds = useMemo(
    () => model.connectionIds.filter((id) => connectionsById.has(id)),
    [model.connectionIds, connectionsById]
  );
  const available = useMemo(
    () => connections.filter((connection) => !effectiveIds.includes(connection.id)),
    [connections, effectiveIds]
  );
  const order = usePrecedenceOrder({
    model: model.model,
    connectionIds: effectiveIds,
    onSetPrecedence,
  });

  const addToEmptyModel = (id: string) => {
    const label = connectionsById.get(id)?.label ?? '';
    void order.commit(
      [id],
      { connectionId: id, preferred: 'up' },
      `Added ${label} to ${model.model}.`
    );
  };

  return (
    <div className="flex flex-col gap-3 border border-chatroom-border bg-chatroom-bg-primary p-3 sm:p-4">
      <div className="min-w-0">
        <h4 className="line-clamp-2 break-all font-mono text-sm font-medium" title={model.model}>
          {model.model}
        </h4>
        {model.variants.length > 1 ? (
          <span className="text-xs text-chatroom-text-muted" title={model.variants.join(', ')}>
            {model.variants.length} variants
          </span>
        ) : null}
      </div>
      {effectiveIds.length === 0 ? (
        <>
          <div className="flex flex-col items-start gap-2 border border-dashed border-chatroom-border p-3">
            <p className="text-xs font-medium uppercase tracking-wide text-chatroom-text-secondary">
              Unconfigured
            </p>
            <p className="text-xs text-chatroom-text-muted">
              Requests for this model use direct opencode-go access.
            </p>
            {available.length > 0 ? (
              <PrecedenceAddConnectionPopover
                model={model.model}
                available={available}
                disabled={order.pending}
                onAdd={(id) => addToEmptyModel(id)}
              />
            ) : null}
          </div>
          <PrecedenceFeedbackStrip feedback={order.feedback} onRetry={() => void order.retry()} />
          <p className="sr-only" role="status" aria-live="polite">
            {order.announcement}
          </p>
        </>
      ) : (
        <>
          <PrecedenceListEditor
            model={model.model}
            connectionIds={effectiveIds}
            connectionsById={connectionsById}
            availableConnections={available}
            order={order}
          />
          {available.length === 0 ? (
            <p className="text-xs text-chatroom-text-muted">All connections added</p>
          ) : null}
        </>
      )}
    </div>
  );
}
