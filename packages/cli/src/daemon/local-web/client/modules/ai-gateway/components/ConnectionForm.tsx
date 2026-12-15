import { AlertCircle, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

import { readFieldError } from '../api';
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
import { Input } from '@/components/ui/input';

type CommonProps = {
  open: true;
  connections: ConnectionView[];
  createConnection: (input: {
    label: string;
    apiKey: string;
  }) => Promise<SocketAck<ConnectionView>>;
  renameConnection: (input: { id: string; label: string }) => Promise<SocketAck<ConnectionView>>;
  replaceConnectionKey: (input: {
    id: string;
    apiKey: string;
  }) => Promise<SocketAck<ConnectionView>>;
  onClose: () => void;
  onSaved: (connection: ConnectionView, announcement: string) => void;
};

type Props = CommonProps &
  (
    | { mode: 'add' }
    | { mode: 'rename'; connection: ConnectionView }
    | { mode: 'replace-key'; connection: ConnectionView }
  );

export function ConnectionForm(props: Props) {
  const {
    mode,
    connections,
    createConnection,
    renameConnection,
    replaceConnectionKey,
    onClose,
    onSaved,
  } = props;
  const connectionId = props.mode === 'add' ? undefined : props.connection.id;

  const [label, setLabel] = useState(() => (props.mode === 'rename' ? props.connection.label : ''));
  const [apiKey, setApiKey] = useState('');
  const [labelError, setLabelError] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const labelInputRef = useRef<HTMLInputElement>(null);
  const keyInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const focusTarget = () => {
      if (mode === 'replace-key') {
        keyInputRef.current?.focus();
      } else if (mode === 'rename') {
        labelInputRef.current?.focus();
        labelInputRef.current?.select();
      } else {
        labelInputRef.current?.focus();
      }
    };
    focusTarget();
    const timer = window.setTimeout(focusTarget, 0);
    return () => window.clearTimeout(timer);
  }, [mode]);

  const close = useCallback(() => {
    setApiKey('');
    onClose();
  }, [onClose]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;

    const trimmedLabel = label.trim();
    const trimmedKey = apiKey.trim();
    let nextLabelError: string | null = null;
    let nextKeyError: string | null = null;

    if (mode !== 'replace-key') {
      if (!trimmedLabel) {
        nextLabelError = 'Enter a label.';
      } else {
        const lower = trimmedLabel.toLowerCase();
        const duplicate = connections.some(
          (existing) =>
            existing.id !== connectionId && existing.label.trim().toLowerCase() === lower
        );
        if (duplicate) nextLabelError = 'A connection with this label already exists.';
      }
    }
    if (mode !== 'rename' && !trimmedKey) {
      nextKeyError = 'Enter an API key.';
    }

    setLabelError(nextLabelError);
    setKeyError(nextKeyError);
    setFormError(null);
    if (nextLabelError || nextKeyError) {
      if (nextLabelError) labelInputRef.current?.focus();
      else keyInputRef.current?.focus();
      return;
    }

    setPending(true);
    let ack: SocketAck<ConnectionView>;
    try {
      if (props.mode === 'add') {
        ack = await createConnection({ label: trimmedLabel, apiKey: trimmedKey });
      } else if (props.mode === 'rename') {
        ack = await renameConnection({ id: props.connection.id, label: trimmedLabel });
      } else {
        ack = await replaceConnectionKey({ id: props.connection.id, apiKey: trimmedKey });
      }
    } catch (error) {
      ack = {
        ok: false,
        error: {
          code: 'internal_error',
          message: error instanceof Error ? error.message : 'Request failed',
        },
      };
    }

    setPending(false);
    if (ack.ok) {
      setApiKey('');
      const saved = ack.data;
      const announcement =
        mode === 'add'
          ? `${saved.label} added.`
          : mode === 'rename'
            ? `${saved.label} renamed.`
            : `API key replaced for ${saved.label}.`;
      onSaved(saved, announcement);
      return;
    }

    const fieldError =
      ack.error.code === 'validation_error' ? readFieldError(ack.error.details) : null;
    if (fieldError?.field === 'label' && mode !== 'replace-key') {
      setLabelError(fieldError.message);
      labelInputRef.current?.focus();
    } else if (fieldError?.field === 'apiKey' && mode !== 'rename') {
      setKeyError(fieldError.message);
      keyInputRef.current?.focus();
    } else {
      setFormError(`Could not save connection. ${ack.error.message}`);
    }
  };

  const title =
    mode === 'add' ? 'Add connection' : mode === 'rename' ? 'Rename connection' : 'Replace API key';
  let description: ReactNode;
  if (props.mode === 'add') {
    description =
      'Save an opencode-go API key. The key stays on this machine and is shown only as a mask after you save it.';
  } else if (props.mode === 'rename') {
    description =
      'The label is used in model precedence lists. Labels are unique, case-insensitively.';
  } else {
    description = (
      <>
        Enter a new key for &quot;{props.connection.label}&quot;. The current key{' '}
        <span className="font-mono">{props.connection.maskedKey}</span> is replaced.
      </>
    );
  }
  const primaryLabel =
    mode === 'add'
      ? pending
        ? 'Adding…'
        : 'Add connection'
      : mode === 'rename'
        ? pending
          ? 'Saving…'
          : 'Save label'
        : pending
          ? 'Saving…'
          : 'Replace key';

  return (
    <Dialog
      open={props.open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !pending) close();
      }}
    >
      <DialogContent showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="mt-4 flex flex-col gap-4"
          onSubmit={(event) => void handleSubmit(event)}
        >
          {mode !== 'replace-key' ? (
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="connection-label"
                className="text-xs font-medium uppercase tracking-wide text-chatroom-text-secondary"
              >
                Label
              </label>
              <Input
                ref={labelInputRef}
                id="connection-label"
                name="label"
                value={label}
                onChange={(event) => {
                  setLabel(event.target.value);
                  if (labelError) setLabelError(null);
                }}
                placeholder="Personal account"
                autoComplete="off"
                disabled={pending}
                aria-invalid={labelError ? true : undefined}
                aria-describedby={labelError ? 'connection-label-error' : undefined}
              />
              {labelError ? (
                <p
                  id="connection-label-error"
                  role="alert"
                  className="flex items-center gap-1 text-xs text-chatroom-status-error"
                >
                  <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
                  {labelError}
                </p>
              ) : null}
            </div>
          ) : null}
          {mode !== 'rename' ? (
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="connection-key"
                className="text-xs font-medium uppercase tracking-wide text-chatroom-text-secondary"
              >
                API key
              </label>
              <Input
                ref={keyInputRef}
                id="connection-key"
                name="apiKey"
                type="password"
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  if (keyError) setKeyError(null);
                }}
                placeholder="Paste opencode-go API key"
                autoComplete="off"
                spellCheck={false}
                disabled={pending}
                aria-invalid={keyError ? true : undefined}
                aria-describedby={keyError ? 'connection-key-error' : undefined}
              />
              {keyError ? (
                <p
                  id="connection-key-error"
                  role="alert"
                  className="flex items-center gap-1 text-xs text-chatroom-status-error"
                >
                  <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
                  {keyError}
                </p>
              ) : null}
            </div>
          ) : null}
          {formError ? (
            <div
              role="alert"
              className="border border-chatroom-status-error/40 bg-chatroom-status-error/10 px-3 py-2 text-xs text-chatroom-status-error"
            >
              {formError}
            </div>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={close}
              className="w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending} className="w-full sm:w-auto">
              {pending ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              {primaryLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
