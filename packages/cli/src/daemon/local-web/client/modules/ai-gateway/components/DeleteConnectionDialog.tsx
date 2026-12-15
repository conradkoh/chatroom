import { Loader2, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import type { ConnectionView } from '../types';

import type { SocketAck } from '@/api/types';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

type Props = {
  connection: ConnectionView;
  open: boolean;
  onClose: () => void;
  onDeleted: (connection: ConnectionView) => void;
  deleteConnection: (input: { id: string }) => Promise<SocketAck<{ deleted: true }>>;
};

export function DeleteConnectionDialog({
  connection,
  open,
  onClose,
  onDeleted,
  deleteConnection,
}: Props) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPending(false);
    setError(null);
  }, [connection.id, open]);

  const handleDelete = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    let ack: SocketAck<{ deleted: true }>;
    try {
      ack = await deleteConnection({ id: connection.id });
    } catch (cause) {
      ack = {
        ok: false,
        error: {
          code: 'internal_error',
          message: cause instanceof Error ? cause.message : 'Request failed',
        },
      };
    }
    setPending(false);
    if (ack.ok) {
      onDeleted(connection);
      return;
    }
    setError(ack.error.message);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !pending) onClose();
      }}
    >
      <DialogContent showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>Delete &quot;{connection.label}&quot;?</DialogTitle>
          <DialogDescription>
            This removes the connection from every model precedence list and deletes the stored key.
            This cannot be undone.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <div
            role="alert"
            className="mt-4 border border-chatroom-status-error/40 bg-chatroom-status-error/10 px-3 py-2 text-xs text-chatroom-status-error"
          >
            Could not delete connection. {error}
          </div>
        ) : null}
        <DialogFooter className="mt-4">
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onClose}
            className="w-full sm:w-auto"
            autoFocus
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={pending}
            onClick={() => void handleDelete()}
            className="w-full sm:w-auto"
          >
            {pending ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Trash2 className="size-4" aria-hidden="true" />
            )}
            {pending ? 'Deleting…' : 'Delete connection'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
