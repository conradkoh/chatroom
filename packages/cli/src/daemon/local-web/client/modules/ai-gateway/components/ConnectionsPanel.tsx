import { useCallback, useState } from 'react';

import type { ConnectionStatusView, ConnectionView } from '../types';
import { ConnectionRow } from './ConnectionRow';

import type { SocketAck } from '@/api/types';

type ToggleError = { message: string; desiredEnabled?: boolean };

type Props = {
  connections: ConnectionView[];
  statuses: ConnectionStatusView[];
  setConnectionEnabled: (input: {
    id: string;
    enabled: boolean;
  }) => Promise<SocketAck<ConnectionView>>;
  onToggled: (connection: ConnectionView, nextEnabled: boolean, ok: boolean) => void;
  onRename: (connection: ConnectionView) => void;
  onReplaceKey: (connection: ConnectionView) => void;
  onDelete: (connection: ConnectionView) => void;
};

export function ConnectionsPanel({
  connections,
  statuses,
  setConnectionEnabled,
  onToggled,
  onRename,
  onReplaceKey,
  onDelete,
}: Props) {
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [actionErrors, setActionErrors] = useState<Map<string, ToggleError>>(new Map());

  const toggle = useCallback(
    async (connection: ConnectionView, nextEnabled: boolean) => {
      const id = connection.id;
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.add(id);
        return next;
      });
      setActionErrors((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });

      let ack: SocketAck<ConnectionView>;
      try {
        ack = await setConnectionEnabled({ id, enabled: nextEnabled });
      } catch (error) {
        ack = {
          ok: false,
          error: {
            code: 'internal_error',
            message: error instanceof Error ? error.message : 'Request failed',
          },
        };
      }

      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });

      if (ack.ok) {
        setActionErrors((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Map(prev);
          next.delete(id);
          return next;
        });
        onToggled(connection, nextEnabled, true);
      } else {
        setActionErrors((prev) => {
          const next = new Map(prev);
          next.set(id, {
            message: nextEnabled
              ? `Could not enable "${connection.label}". ${ack.error.message}`
              : `Could not disable "${connection.label}". ${ack.error.message}`,
            desiredEnabled: nextEnabled,
          });
          return next;
        });
        onToggled(connection, nextEnabled, false);
      }
    },
    [onToggled, setConnectionEnabled]
  );

  return (
    <section className="border border-chatroom-border bg-chatroom-bg-secondary">
      <div className="flex items-center justify-between gap-2 border-b border-chatroom-border px-3 py-2.5 sm:px-4">
        <h3 className="text-sm font-semibold uppercase tracking-wider">Connections</h3>
        <span className="font-mono text-xs tabular-nums text-chatroom-text-muted">
          {connections.length}
        </span>
      </div>
      <div className="flex flex-col gap-2 p-3 sm:p-4">
        {connections.map((connection) => (
          <ConnectionRow
            key={connection.id}
            connection={connection}
            status={statuses.find((status) => status.connectionId === connection.id)}
            pending={pendingIds.has(connection.id)}
            error={actionErrors.get(connection.id)}
            onToggle={(enabled) => void toggle(connection, enabled)}
            onRetryToggle={(enabled) => void toggle(connection, enabled)}
            onRename={() => onRename(connection)}
            onReplaceKey={() => onReplaceKey(connection)}
            onDelete={() => onDelete(connection)}
          />
        ))}
      </div>
    </section>
  );
}
