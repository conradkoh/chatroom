'use client';

import { AlertTriangle, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';

import { findPresetByName, validatePresetName } from '../lib/presetCopy';
import type {
  AgentModelPresetLimitValues,
  AgentModelPresetSummary,
  WriteAgentModelPresetResult,
} from '../types/modelPresets';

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
import { cn } from '@/lib/utils';
import {
  chatroomLabelClassName,
  chatroomIndustrialButtonPrimaryClassName,
} from '@/modules/chatroom/components/shared/industrialDialogStyles';

export interface SavePresetDialogProps {
  open: boolean;
  initialName: string;
  limits: AgentModelPresetLimitValues;
  presets: readonly AgentModelPresetSummary[];
  finalFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSubmit: (name: string) => Promise<WriteAgentModelPresetResult>;
}

/** Surface 2: the save and update dialog. */
// fallow-ignore-next-line complexity
export function SavePresetDialog(props: SavePresetDialogProps) {
  const [name, setName] = useState(props.initialName);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // The dialog opens with the name focused and selected, so typing replaces a
  // prefilled name. Select on the next frame: the dialog's own focus manager
  // runs after mount and would otherwise leave the caret at the end.
  useEffect(() => {
    if (!props.open) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [props.open]);

  // The same dialog serves create and update, so reset on every open.
  useEffect(() => {
    if (!props.open) return;
    setName(props.initialName);
    setTouched(false);
    setSaving(false);
    setActionError(null);
  }, [props.open, props.initialName]);

  const validation = validatePresetName({ raw: name, maxLength: props.limits.nameMaxLength });
  const existing = findPresetByName(props.presets, name);
  const replaces = existing !== null;
  const atLimit = !replaces && props.presets.length >= props.limits.presetLimit;
  const showValidation = touched && !validation.ok;
  const canSubmit = validation.ok && !atLimit && !saving;

  // fallow-ignore-next-line complexity
  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setActionError(null);
    try {
      const result = await props.onSubmit(name);
      switch (result.outcome) {
        case 'saved':
          props.onClose();
          return;
        case 'invalid_name':
        case 'limit_reached':
        case 'no_configuration':
          setActionError(result.message);
          break;
        case 'unavailable':
          setActionError(result.reason.message);
          break;
      }
    } catch {
      setActionError('Could not save the preset.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (!next && !saving) props.onClose();
      }}
    >
      <DialogContent
        data-testid="preset-save-dialog"
        showCloseButton={!saving}
        finalFocus={props.finalFocusRef}
        onEscapeKeyDown={(event) => {
          if (saving) event.preventDefault();
        }}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{replaces ? 'Update preset' : 'Save preset'}</DialogTitle>
          <DialogDescription className="text-xs">
            Saves the harness and model of every agent that has a saved configuration on this
            workspace.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1">
          <label
            htmlFor="preset-name-input"
            className={`block ${chatroomLabelClassName} text-chatroom-text-secondary`}
          >
            Name
          </label>
          <div className="flex items-center gap-2">
            <Input
              id="preset-name-input"
              ref={inputRef}
              type="text"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setTouched(true);
                setActionError(null);
              }}
              disabled={saving}
              aria-invalid={showValidation ? true : undefined}
              aria-describedby="preset-name-meta"
              placeholder="e.g. Deep work"
              data-testid="preset-name-input"
              className={cn(
                'h-9 min-w-0 flex-1 border border-chatroom-border bg-chatroom-bg-secondary px-2 text-xs font-bold text-chatroom-text-primary rounded-none outline-none placeholder:font-normal placeholder:text-chatroom-text-muted focus-visible:ring-0 focus-visible:border-chatroom-border-strong disabled:opacity-50',
                showValidation && 'border-chatroom-status-error'
              )}
            />
            <span
              data-testid="preset-name-counter"
              className={cn(
                'w-12 shrink-0 text-right text-[10px] font-mono tabular-nums',
                showValidation ? 'text-chatroom-status-error' : 'text-chatroom-text-muted'
              )}
            >
              {name.trim().length}/{props.limits.nameMaxLength}
            </span>
          </div>
          <div id="preset-name-meta" className="space-y-1">
            {showValidation && !validation.ok ? (
              <p
                role="alert"
                data-testid="preset-name-error"
                className="text-[10px] leading-4 text-chatroom-status-error"
              >
                {validation.message}
              </p>
            ) : null}
            {replaces && !showValidation ? (
              <p
                data-testid="preset-replace-warning"
                className="flex items-start gap-1 text-[10px] leading-4 text-chatroom-status-warning"
              >
                <AlertTriangle size={12} aria-hidden className="mt-0.5 shrink-0" />A preset named “
                {existing.name}” exists. Saving replaces it for this machine and team.
              </p>
            ) : null}
            {atLimit ? (
              <p
                data-testid="preset-limit-warning"
                className="text-[10px] leading-4 text-chatroom-status-warning"
              >
                You have {props.limits.presetLimit} presets. Delete one before you save a new
                preset.
              </p>
            ) : null}
            {actionError ? (
              <p
                role="alert"
                data-testid="preset-save-error"
                className="text-[10px] leading-4 text-chatroom-status-error"
              >
                {actionError}
              </p>
            ) : null}
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={props.onClose}
            disabled={saving}
            className="w-full sm:w-auto"
            data-testid="preset-save-cancel"
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={submit}
            disabled={!canSubmit}
            aria-busy={saving}
            data-testid="preset-save-submit"
            className={cn('w-full sm:w-auto', chatroomIndustrialButtonPrimaryClassName)}
          >
            {saving ? (
              <>
                <Loader2
                  size={14}
                  aria-hidden
                  className="animate-spin motion-reduce:animate-none"
                />
                Saving...
              </>
            ) : replaces ? (
              'Update preset'
            ) : (
              'Save preset'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
