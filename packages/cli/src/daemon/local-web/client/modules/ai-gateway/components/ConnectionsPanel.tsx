import { useCallback, useEffect, useState } from 'react';

import { toSocketFailure } from '../api';
import type {
  ConnectionAck,
  ConnectionStatusView,
  ConnectionView,
  KeyCheckEntryView,
  SetConnectionEnabledInput,
} from '../schemas';
import { ConnectionRow, type ConnectionRowError } from './ConnectionRow';

import type { SocketAck } from '@/api/types';

type Props = {
  connections: ConnectionView[];
  statuses: ConnectionStatusView[];
  keyChecks: KeyCheckEntryView[];
  setConnectionEnabled: (input: SetConnectionEnabledInput) => Promise<ConnectionAck>;
  checkConnectionKey: (input: { id: string }) => Promise<SocketAck<KeyCheckEntryView | null>>;
  keyReplacementReset?: { connectionId: string; version: number } | null;
  onToggled: (connection: ConnectionView, nextEnabled: boolean, ok: boolean) => void;
  onRename: (connection: ConnectionView) => void;
  onReplaceKey: (connection: ConnectionView) => void;
  onDelete: (connection: ConnectionView) => void;
};

export function ConnectionsPanel({
  connections,
  statuses,
  keyChecks,
  setConnectionEnabled,
  checkConnectionKey,
  keyReplacementReset = null,
  onToggled,
  onRename,
  onReplaceKey,
  onDelete,
}: Props) {
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [checkPendingIds, setCheckPendingIds] = useState<Set<string>>(new Set());
  const [actionErrors, setActionErrors] = useState<Map<string, ConnectionRowError>>(new Map());

  useEffect(() => {
    if (!keyReplacementReset) return;
    const connectionId = keyReplacementReset.connectionId;
    setActionErrors((prev) => {
      if (prev.get(connectionId)?.kind !== 'check') return prev;
      const next = new Map(prev);
      next.delete(connectionId);
      return next;
    });
  }, [keyReplacementReset]);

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

      let ack: ConnectionAck;
      try {
        ack = await setConnectionEnabled({ id, enabled: nextEnabled });
      } catch (error) {
        ack = toSocketFailure(error);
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
            kind: 'toggle',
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

  const checkKey = useCallback(
    async (connection: ConnectionView) => {
      const id = connection.id;
      if (pendingIds.has(id) || checkPendingIds.has(id)) return;
      setCheckPendingIds((prev) => new Set(prev).add(id));
      setActionErrors((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });

      let ack: SocketAck<KeyCheckEntryView | null>;
      try {
        ack = await checkConnectionKey({ id });
      } catch (error) {
        ack = toSocketFailure(error);
      }

      setCheckPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });

      if (!ack.ok) {
        setActionErrors((prev) => {
          const next = new Map(prev);
          next.set(id, { kind: 'check', message: `Could not check key. ${ack.error.message}` });
          return next;
        });
      }
    },
    [checkConnectionKey, checkPendingIds, pendingIds]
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
        {connections.map((connection) => {
          const keyCheck = keyChecks.find((check) => check.connectionId === connection.id);
          const checking = checkPendingIds.has(connection.id) || keyCheck?.status === 'checking';
          return (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              status={statuses.find((status) => status.connectionId === connection.id)}
              pending={pendingIds.has(connection.id)}
              checking={checking}
              keyCheck={keyCheck}
              error={actionErrors.get(connection.id)}
              onToggle={(enabled) => void toggle(connection, enabled)}
              onRetryToggle={(enabled) => void toggle(connection, enabled)}
              onCheckKey={() => void checkKey(connection)}
              onRetryCheck={() => void checkKey(connection)}
              onRename={() => onRename(connection)}
              onReplaceKey={() => onReplaceKey(connection)}
              onDelete={() => onDelete(connection)}
            />
          );
        })}
      </div>
    </section>
  );
}
