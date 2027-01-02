import { AlertCircle, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from './ui/button';
import { Input } from './ui/input';
import { validateModuleUrl } from '../../shared/module-url';
import {
  SHELL_COPY,
  URL_VALIDATION_MESSAGES,
  type SaveSettingsResponse,
  type SettingsValues,
  type UrlValidationCode,
} from '../../shared/shell-contract';

type FieldKey = keyof SettingsValues;
type FieldError = { code: UrlValidationCode; message: string };
type SaveState =
  | { status: 'idle' }
  | { status: 'saving' }
  | { status: 'saved'; settings: SettingsValues }
  | { status: 'failed'; message: string };

export type DaemonIssue = { checkedUrl: string; message: string };

type Props = {
  saved: SettingsValues;
  daemonIssue: DaemonIssue | null;
  onSave: (values: SettingsValues) => Promise<SaveSettingsResponse>;
  onClose: () => void;
};

const FIELDS: readonly {
  key: FieldKey;
  id: string;
  label: string;
  hint: string;
  placeholder: string;
  hintId: string;
  errorId: string;
}[] = [
  {
    key: 'chatroomUrl',
    id: 'settings-chatroom-url',
    label: SHELL_COPY.chatroomUrlLabel,
    hint: SHELL_COPY.chatroomUrlHint,
    placeholder: 'http://localhost:3000',
    hintId: 'settings-chatroom-url-hint',
    errorId: 'settings-chatroom-url-error',
  },
  {
    key: 'daemonUrl',
    id: 'settings-daemon-url',
    label: SHELL_COPY.daemonUrlLabel,
    hint: SHELL_COPY.daemonUrlHint,
    placeholder: 'http://127.0.0.1:18765',
    hintId: 'settings-daemon-url-hint',
    errorId: 'settings-daemon-url-error',
  },
];

export function SettingsSurface({ saved, daemonIssue, onSave, onClose }: Props) {
  const [draft, setDraft] = useState<SettingsValues>(saved);
  const [errors, setErrors] = useState<Partial<Record<FieldKey, FieldError>>>({});
  const [attempted, setAttempted] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>({ status: 'idle' });
  const inputs = useRef<Partial<Record<FieldKey, HTMLInputElement | null>>>({});
  const pendingFocus = useRef<FieldKey | null>(null);

  const saving = saveState.status === 'saving';
  const committed = saveState.status === 'saved' ? saveState.settings : saved;
  const dirty =
    draft.chatroomUrl !== committed.chatroomUrl || draft.daemonUrl !== committed.daemonUrl;

  const initialDaemonIssue = useRef(daemonIssue);

  useEffect(() => {
    inputs.current[initialDaemonIssue.current !== null ? 'daemonUrl' : 'chatroomUrl']?.focus();
  }, []);

  // Focus after the render that re-enables the inputs: a disabled input ignores focus().
  useEffect(() => {
    if (saving) return;
    const field = pendingFocus.current;
    if (field === null) return;
    pendingFocus.current = null;
    inputs.current[field]?.focus();
  });

  // Listen on document so Escape closes the surface from any focus target. After Save, the
  // disabled Save button drops focus to <body>, and a root-level handler never sees the keydown.
  useEffect(() => {
    if (saving) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [saving, onClose]);

  const updateField = (key: FieldKey, value: string) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    if (saveState.status === 'saved' || saveState.status === 'failed') {
      setSaveState({ status: 'idle' });
    }
    if (attempted) {
      const result = validateModuleUrl(value);
      setErrors((prev) => {
        const next = { ...prev };
        if (result.ok) {
          delete next[key];
        } else {
          next[key] = { code: result.code, message: result.message };
        }
        return next;
      });
    }
  };

  const validateAll = (values: SettingsValues) => {
    const next: Partial<Record<FieldKey, FieldError>> = {};
    let firstInvalid: FieldKey | null = null;
    let normalized: SettingsValues = values;
    for (const field of FIELDS) {
      const result = validateModuleUrl(values[field.key]);
      if (!result.ok) {
        next[field.key] = { code: result.code, message: result.message };
        firstInvalid ??= field.key;
      } else {
        normalized = { ...normalized, [field.key]: result.url };
      }
    }
    return { errors: next, firstInvalid, normalized };
  };

  const handleSave = async () => {
    setAttempted(true);
    const { errors: nextErrors, firstInvalid, normalized } = validateAll(draft);
    if (firstInvalid) {
      setErrors(nextErrors);
      setSaveState({ status: 'idle' });
      pendingFocus.current = firstInvalid;
      return;
    }
    setErrors({});
    setSaveState({ status: 'saving' });
    const result = await onSave(normalized);
    if (result.ok) {
      setDraft(result.settings);
      setSaveState({ status: 'saved', settings: result.settings });
      return;
    }
    if (result.reason === 'invalid') {
      setErrors({
        [result.field]: { code: result.code, message: URL_VALIDATION_MESSAGES[result.code] },
      });
      setSaveState({ status: 'idle' });
      pendingFocus.current = result.field;
      return;
    }
    setSaveState({ status: 'failed', message: SHELL_COPY.saveFailed });
  };

  const feedback = (() => {
    if (saveState.status === 'failed') {
      return (
        <p
          role="alert"
          className="flex items-center gap-1.5 text-xs font-medium text-chatroom-status-error"
        >
          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
          {saveState.message}
        </p>
      );
    }
    if (saveState.status === 'saved' && !dirty) {
      return (
        <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-chatroom-status-success">
          <span className="size-1.5 shrink-0 bg-chatroom-status-success" aria-hidden="true" />
          {SHELL_COPY.saved}
        </p>
      );
    }
    if (dirty) {
      return (
        <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-chatroom-status-warning">
          <span className="size-1.5 shrink-0 bg-chatroom-status-warning" aria-hidden="true" />
          {SHELL_COPY.unsaved}
        </p>
      );
    }
    return null;
  })();

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-xl px-4 py-6">
        <div className="mb-6 border-b-2 border-chatroom-border pb-3">
          <h1 className="text-sm font-bold uppercase tracking-wider text-chatroom-text-primary">
            {SHELL_COPY.settingsTitle}
          </h1>
          <p className="mt-1 text-xs text-chatroom-text-muted">{SHELL_COPY.settingsDescription}</p>
        </div>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
        >
          {FIELDS.map((field) => {
            const error = errors[field.key];
            const showDaemonIssue =
              field.key === 'daemonUrl' &&
              daemonIssue !== null &&
              draft.daemonUrl.trim() === daemonIssue.checkedUrl;
            const describedBy = [
              field.hintId,
              ...(showDaemonIssue ? ['settings-daemon-url-issue'] : []),
              ...(error ? [field.errorId] : []),
            ].join(' ');
            return (
              <div key={field.key} className="flex flex-col gap-1.5">
                <label
                  htmlFor={field.id}
                  className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted"
                >
                  {field.label}
                </label>
                <Input
                  ref={(node) => {
                    inputs.current[field.key] = node;
                  }}
                  id={field.id}
                  name={field.key}
                  type="text"
                  inputMode="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={field.placeholder}
                  value={draft[field.key]}
                  disabled={saving}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={describedBy}
                  onChange={(event) => updateField(field.key, event.target.value)}
                />
                <p id={field.hintId} className="text-xs text-chatroom-text-muted">
                  {field.hint}
                </p>
                {showDaemonIssue && (
                  <p
                    id="settings-daemon-url-issue"
                    className="flex items-start gap-1.5 text-xs text-chatroom-status-warning"
                  >
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    {daemonIssue.message}
                  </p>
                )}
                {error && (
                  <p
                    id={field.errorId}
                    role="alert"
                    className="flex items-start gap-1.5 text-xs font-medium text-chatroom-status-error"
                  >
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    {error.message}
                  </p>
                )}
              </div>
            );
          })}
          <div className="mt-2 flex items-center justify-between gap-3 border-t-2 border-chatroom-border pt-4">
            <div className="flex min-h-4 min-w-0 flex-1 items-center">{feedback}</div>
            <div className="flex shrink-0 items-center gap-2">
              <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
                {SHELL_COPY.close}
              </Button>
              <Button type="submit" disabled={saving || !dirty} className="min-w-[96px]">
                {saving && (
                  <Loader2
                    className="size-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                )}
                {saving ? SHELL_COPY.saving : SHELL_COPY.save}
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
