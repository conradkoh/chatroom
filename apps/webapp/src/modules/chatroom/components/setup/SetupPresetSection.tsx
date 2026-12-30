'use client';

import { ChevronDown, Loader2 } from 'lucide-react';
import { useState } from 'react';

import {
  PickerOptionRow,
  PickerScrollBody,
  PickerSearch,
  ResponsivePickerShell,
  filterPickerItems,
  usePickerSearchState,
} from '../picker';

import { InlineFeedback } from '@/components/inline-feedback';

export type SetupPresetSectionState = 'loading' | 'unavailable' | 'ready';

export interface SetupPresetSummaryModel {
  tone: 'success' | 'warning' | 'error';
  message: string;
  /** The one recovery action for this summary: Retry in the plan-error state, Dismiss in the plan-gone state. Absent otherwise. */
  action?: 'retry' | 'dismiss';
}

export interface SetupPresetSectionProps {
  state: SetupPresetSectionState;
  presets: readonly { presetId: string; name: string }[];
  /** Trigger label already resolved by the parent: loading, unavailable, applied name, or "No preset". */
  triggerLabel: string;
  /** Setup-applied preset id. Marks the Active row. Null means no row is active. */
  appliedPresetId: string | null;
  modified: boolean;
  /** True while a plan load is pending. Trigger disabled; status line shows the applying copy. */
  isApplyingPlan: boolean;
  applyingName: string | null;
  /** Parent busy gate, currently Start Agents in flight. */
  disabled: boolean;
  unavailableReason: string | null;
  summary: SetupPresetSummaryModel | null;
  onSelectPreset: (preset: { presetId: string; name: string }) => void;
  onRetryPlan: () => void;
  onDismissPlan: () => void;
}

const SUMMARY_TONE_CLASS: Record<SetupPresetSummaryModel['tone'], string> = {
  success: 'text-chatroom-status-success',
  warning: 'text-chatroom-status-warning',
  error: 'text-chatroom-status-error',
};

/**
 * Presentational preset picker for the setup agents step. It owns picker open and search
 * state only; the parent owns preset resolution, the plan load, and the applied state.
 * Setup picks configure cards locally and never save, edit, delete, or apply a preset.
 */
// fallow-ignore-next-line complexity
export function SetupPresetSection(props: SetupPresetSectionProps) {
  const [open, setOpen] = useState(false);
  const { searchTerm, setSearchTerm, handleOpenChange } = usePickerSearchState(setOpen);
  const filtered = filterPickerItems(props.presets, searchTerm, (preset) => preset.name);
  const triggerDisabled = props.state !== 'ready' || props.disabled || props.isApplyingPlan;

  return (
    <section
      data-testid="setup-preset-section"
      className="border border-chatroom-border bg-chatroom-bg-surface p-4"
    >
      <p className="text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted">
        Model preset
      </p>
      <div className="mt-2">
        <ResponsivePickerShell
          open={open}
          onOpenChange={handleOpenChange}
          title="Model preset"
          align="start"
          contentClassName="w-72"
          disabled={triggerDisabled}
          trigger={
            <button
              type="button"
              data-testid="preset-trigger"
              data-modified={props.modified ? 'true' : 'false'}
              disabled={triggerDisabled}
              aria-busy={props.state === 'loading'}
              title={
                props.state === 'unavailable' && props.unavailableReason
                  ? props.unavailableReason
                  : undefined
              }
              className="h-10 w-full bg-chatroom-bg-tertiary border border-chatroom-border px-2 text-[10px] font-bold text-chatroom-text-primary hover:border-chatroom-border-strong focus:outline-none focus:border-chatroom-accent flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {props.modified ? (
                <span aria-hidden className="w-1.5 h-1.5 shrink-0 bg-chatroom-status-warning" />
              ) : null}
              <span className="flex-1 min-w-0 truncate text-left">{props.triggerLabel}</span>
              <ChevronDown size={10} className="shrink-0 text-chatroom-text-muted" />
            </button>
          }
        >
          <PickerSearch
            value={searchTerm}
            onChange={setSearchTerm}
            placeholder="Search presets..."
          />
          <PickerScrollBody maxHeightClassName="max-h-60">
            {filtered.length === 0 ? (
              <p className="px-3 py-2 text-xs text-chatroom-text-muted">
                {props.presets.length === 0
                  ? 'No presets for this machine and team.'
                  : 'No presets match.'}
              </p>
            ) : (
              filtered.map((preset) => (
                <PickerOptionRow
                  key={preset.presetId}
                  selected={preset.presetId === props.appliedPresetId}
                  onSelect={() => {
                    handleOpenChange(false);
                    props.onSelectPreset(preset);
                  }}
                  endAdornment={
                    preset.presetId === props.appliedPresetId ? (
                      <span className="shrink-0 text-[10px] uppercase text-chatroom-status-success">
                        Active
                      </span>
                    ) : undefined
                  }
                >
                  <span className="block max-w-[9rem] truncate text-[11px] font-bold text-chatroom-text-primary">
                    {preset.name}
                  </span>
                </PickerOptionRow>
              ))
            )}
          </PickerScrollBody>
        </ResponsivePickerShell>
      </div>
      {props.state === 'unavailable' && props.unavailableReason ? (
        <InlineFeedback
          variant="text"
          feedback={{ id: 0, tone: 'error', message: props.unavailableReason }}
          data-testid="setup-preset-unavailable"
          className="mt-2 text-[10px] leading-4"
        />
      ) : props.isApplyingPlan ? (
        <p
          role="status"
          data-testid="setup-preset-applying"
          className="mt-2 flex items-center gap-1.5 text-[10px] leading-4 text-chatroom-text-muted"
        >
          <Loader2 size={12} className="animate-spin shrink-0" />
          {`Applying "${props.applyingName ?? ''}"...`}
        </p>
      ) : props.summary ? (
        <>
          <p
            role="status"
            data-testid="setup-preset-summary"
            data-tone={props.summary.tone}
            className={`mt-2 text-[11px] leading-4 ${SUMMARY_TONE_CLASS[props.summary.tone]}`}
          >
            {props.summary.message}
          </p>
          {props.summary.action === 'retry' ? (
            <button
              type="button"
              data-testid="setup-preset-retry"
              onClick={props.onRetryPlan}
              className="mt-2 py-1.5 text-[10px] font-bold uppercase tracking-wider text-chatroom-accent hover:text-chatroom-text-primary"
            >
              Retry
            </button>
          ) : null}
          {props.summary.action === 'dismiss' ? (
            <button
              type="button"
              data-testid="setup-preset-dismiss"
              onClick={props.onDismissPlan}
              className="mt-2 py-1.5 text-[10px] font-bold uppercase tracking-wider text-chatroom-accent hover:text-chatroom-text-primary"
            >
              Dismiss
            </button>
          ) : null}
        </>
      ) : props.state === 'ready' && props.presets.length === 0 ? (
        <p
          data-testid="setup-preset-empty"
          className="mt-2 text-[10px] leading-4 text-chatroom-text-muted"
        >
          No presets for this machine and team yet. Set a harness and model for each agent below.
        </p>
      ) : null}
    </section>
  );
}
