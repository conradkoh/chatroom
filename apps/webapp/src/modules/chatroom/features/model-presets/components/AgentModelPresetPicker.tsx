'use client';

import { ChevronDown, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useState, type RefObject } from 'react';

import {
  PickerOptionRow,
  PickerScrollBody,
  PickerSearch,
  ResponsivePickerShell,
  filterPickerItems,
  usePickerSearchState,
} from '../../../components/picker';
import type { ActiveAgentModelPreset, AgentModelPresetSummary } from '../types/modelPresets';

import { cn } from '@/lib/utils';

export interface AgentModelPresetPickerProps {
  presets: readonly AgentModelPresetSummary[];
  activePreset: ActiveAgentModelPreset | null;
  isLoading: boolean;
  /** A backend `unavailable` reason or a query error message. */
  unavailableReason: string | null;
  canSave: boolean;
  saveDisabledReason: string;
  disabled?: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onSaveNew: () => void;
  onSelect: (preset: AgentModelPresetSummary) => void;
  onEdit: (preset: AgentModelPresetSummary) => void;
  onUpdateFromCurrent: (preset: AgentModelPresetSummary) => void;
  onRequestDelete: (preset: AgentModelPresetSummary) => void;
}

interface PresetRowActionsProps {
  preset: AgentModelPresetSummary;
  canSave: boolean;
  saveDisabledReason: string;
  disabled?: boolean;
  onClosePicker: () => void;
  onEdit: (preset: AgentModelPresetSummary) => void;
  onUpdateFromCurrent: (preset: AgentModelPresetSummary) => void;
  onRequestDelete: (preset: AgentModelPresetSummary) => void;
}

/**
 * The trailing row actions: update from the current configuration (blue),
 * edit the stored preset, and delete. Each action closes the picker first.
 */
function PresetRowActions(props: PresetRowActionsProps) {
  const { preset } = props;
  return (
    <div className="flex shrink-0 items-center self-center pr-2">
      <button
        type="button"
        onClick={() => {
          props.onClosePicker();
          props.onUpdateFromCurrent(preset);
        }}
        disabled={!props.canSave || props.disabled}
        aria-label={`Update preset ${preset.name} from current configuration`}
        title={
          props.disabled
            ? 'Wait for the team switch to finish'
            : props.canSave
              ? 'Update preset from current configuration'
              : props.saveDisabledReason
        }
        data-testid={`preset-update-from-current-${preset.name}`}
        className="inline-flex h-8 w-8 items-center justify-center text-chatroom-status-info transition-opacity enabled:hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <RefreshCw size={12} aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={() => {
          props.onClosePicker();
          props.onEdit(preset);
        }}
        aria-label={`Edit preset ${preset.name}`}
        title="Edit preset"
        data-testid={`preset-edit-${preset.name}`}
        className="inline-flex h-8 w-8 items-center justify-center text-chatroom-text-muted transition-colors hover:text-chatroom-text-primary"
      >
        <Pencil size={12} aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={() => {
          props.onClosePicker();
          props.onRequestDelete(preset);
        }}
        aria-label={`Delete preset ${preset.name}`}
        title="Delete preset"
        data-testid={`preset-delete-${preset.name}`}
        className="inline-flex h-8 w-8 items-center justify-center text-chatroom-text-muted transition-colors hover:text-chatroom-status-error"
      >
        <Trash2 size={12} aria-hidden="true" />
      </button>
    </div>
  );
}

/** Surface 1: the preset trigger and the picker panel. */
// fallow-ignore-next-line complexity
export function AgentModelPresetPicker(props: AgentModelPresetPickerProps) {
  const [open, setOpen] = useState(false);
  const { searchTerm, setSearchTerm, handleOpenChange } = usePickerSearchState(setOpen);
  const filtered = filterPickerItems(props.presets, searchTerm, (preset) => preset.name);
  const blocked = props.isLoading || props.unavailableReason !== null;
  const label = props.isLoading
    ? 'Loading presets...'
    : props.unavailableReason
      ? 'Presets unavailable'
      : (props.activePreset?.name ?? 'No preset');
  const modified = props.activePreset?.modified === true;

  return (
    <ResponsivePickerShell
      open={open}
      onOpenChange={handleOpenChange}
      title="Model preset"
      align="start"
      contentClassName="w-72"
      disabled={blocked}
      trigger={
        <button
          ref={props.triggerRef}
          type="button"
          disabled={props.disabled || blocked}
          aria-busy={props.isLoading}
          title={
            props.activePreset
              ? `Model preset: ${props.activePreset.name}`
              : 'Model preset: no preset'
          }
          data-testid="preset-trigger"
          data-modified={modified ? 'true' : 'false'}
          className="h-[29px] w-full bg-chatroom-bg-tertiary border border-chatroom-border px-2 text-[10px] font-bold text-chatroom-text-primary hover:border-chatroom-border-strong focus:outline-none focus:border-chatroom-accent flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {modified ? (
            <span aria-hidden className="w-1.5 h-1.5 shrink-0 bg-chatroom-status-warning" />
          ) : null}
          <span
            className={cn(
              'flex-1 min-w-0 truncate text-left',
              !props.activePreset && 'text-chatroom-text-muted'
            )}
          >
            {label}
          </span>
          <ChevronDown size={10} className="shrink-0 text-chatroom-text-muted" />
        </button>
      }
    >
      <PickerSearch value={searchTerm} onChange={setSearchTerm} placeholder="Search presets..." />
      <PickerScrollBody maxHeightClassName="max-h-60">
        {filtered.length === 0 ? (
          <p className="px-3 py-2 text-xs text-chatroom-text-muted">
            {props.presets.length === 0
              ? 'No presets yet. Save the current configuration to reuse it.'
              : 'No presets match.'}
          </p>
        ) : (
          filtered.map((preset) => {
            const isActive = preset.presetId === props.activePreset?.presetId;
            return (
              <PickerOptionRow
                key={preset.presetId}
                selected={isActive}
                onSelect={() => {
                  handleOpenChange(false);
                  props.onSelect(preset);
                }}
                endAdornment={
                  isActive ? (
                    <span className="shrink-0 text-[10px] uppercase text-chatroom-status-success">
                      Active
                    </span>
                  ) : undefined
                }
                trailingActions={
                  <PresetRowActions
                    preset={preset}
                    canSave={props.canSave}
                    saveDisabledReason={props.saveDisabledReason}
                    disabled={props.disabled}
                    onClosePicker={() => handleOpenChange(false)}
                    onEdit={props.onEdit}
                    onUpdateFromCurrent={props.onUpdateFromCurrent}
                    onRequestDelete={props.onRequestDelete}
                  />
                }
              >
                <span className="block max-w-[9rem] truncate text-[11px] font-bold text-chatroom-text-primary">
                  {preset.name}
                </span>
              </PickerOptionRow>
            );
          })
        )}
      </PickerScrollBody>
      <div className="shrink-0 border-t border-chatroom-border p-2">
        <button
          type="button"
          disabled={!props.canSave}
          title={
            props.canSave ? 'Save the current configuration as a preset' : props.saveDisabledReason
          }
          onClick={() => {
            handleOpenChange(false);
            props.onSaveNew();
          }}
          data-testid="preset-save-new"
          className="flex h-7 w-full items-center justify-center gap-1.5 border border-chatroom-border bg-chatroom-bg-secondary px-2 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-primary transition-colors enabled:hover:bg-chatroom-bg-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus size={12} aria-hidden="true" />
          Save preset...
        </button>
        {!props.canSave ? (
          <p
            data-testid="preset-save-disabled-reason"
            className="mt-1 text-[10px] leading-4 text-chatroom-status-warning"
          >
            {props.saveDisabledReason}
          </p>
        ) : null}
      </div>
    </ResponsivePickerShell>
  );
}
