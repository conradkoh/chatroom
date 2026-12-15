import { Loader2, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { toSocketFailure } from '../api';
import type { ConnectionView, DeleteConnectionAck, DeleteConnectionInput } from '../schemas';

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
  isLastConnection: boolean;
  onClose: () => void;
  onDeleted: (connection: ConnectionView) => void;
  deleteConnection: (input: DeleteConnectionInput) => Promise<DeleteConnectionAck>;
};

export function DeleteConnectionDialog({
  connection,
  open,
  isLastConnection,
  onClose,
  onDeleted,
  deleteConnection,
}: Props) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDelete = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    let ack: DeleteConnectionAck;
    try {
      ack = await deleteConnection({ id: connection.id });
    } catch (cause) {
      ack = toSocketFailure(cause);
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
            {isLastConnection
              ? 'This removes the connection from every model precedence list, deletes the stored key, and turns off the AI Gateway. chatroom-local-ai-gateway models will be hidden and saved gateway selections will fail. opencode-go models stay direct. This cannot be undone.'
              : 'This removes the connection from every model precedence list and deletes the stored key. This cannot be undone.'}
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
