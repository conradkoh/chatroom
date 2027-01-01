'use client';

import type { EphemeralCreatePresetOptionsResult } from '@workspace/backend/src/domain/usecase/agent/agent-model-presets';
import { ChevronDown } from 'lucide-react';
import { useState } from 'react';

import { EPHEMERAL_CREATE_CHOICES } from './ephemeralCopy';
import type {
  EphemeralPresetChoice,
  EphemeralPresetPick,
  EphemeralTeamChoice,
} from './ephemeralCreateChoices';
import { useTeamConfigs } from '../../hooks/use-team-configs';
import {
  PickerOptionRow,
  PickerPanelHeader,
  PickerScrollBody,
  PickerSearch,
  ResponsivePickerShell,
  filterPickerItems,
  usePickerSearchState,
} from '../picker';

import { Skeleton } from '@/components/ui/skeleton';

export interface EphemeralCreateChoicesProps {
  /** False until the eligibility read resolves; the region renders its placeholder. */
  ready: boolean;
  /** The preset options read for the current team choice. undefined while it loads. */
  options: EphemeralCreatePresetOptionsResult | undefined;
  teamChoice: EphemeralTeamChoice;
  preset: EphemeralPresetChoice;
  /** True while a create is in flight. Both triggers disable. */
  disabled: boolean;
  onTeamChange: (team: EphemeralTeamChoice) => void;
  onPresetPick: (pick: EphemeralPresetPick) => void;
}

const REGION_CLASS = 'grid shrink-0 gap-2 border-t border-chatroom-border pt-2 sm:grid-cols-2';
const LABEL_CLASS =
  'block text-[10px] font-bold uppercase tracking-wider leading-4 text-chatroom-text-muted';
const TRIGGER_CLASS =
  'flex h-9 w-full cursor-pointer items-center justify-between gap-1 border border-chatroom-border bg-chatroom-bg-tertiary px-2 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-primary hover:border-chatroom-border-strong focus:border-chatroom-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 sm:h-8';
const CHEVRON_CLASS = 'shrink-0 text-chatroom-text-muted';
const ROW_TITLE_CLASS = 'block truncate text-[11px] font-bold text-chatroom-text-primary';
const ROW_NOTE_CLASS = 'mt-0.5 block truncate text-[10px] text-chatroom-text-secondary';
const NOTE_CLASS = 'px-3 py-2 text-[10px] leading-4 text-chatroom-text-muted';

// fallow-ignore-next-line complexity
export function EphemeralCreateChoices(props: EphemeralCreateChoicesProps) {
  const copy = EPHEMERAL_CREATE_CHOICES;
  const { teams, getById } = useTeamConfigs();
  const [teamOpen, setTeamOpen] = useState(false);
  const [presetOpen, setPresetOpen] = useState(false);
  const { searchTerm, setSearchTerm, handleOpenChange } = usePickerSearchState(setPresetOpen);

  if (!props.ready) {
    return (
      <div
        data-testid="new-ephemeral-choices-loading"
        role="status"
        aria-label={copy.loadingChoices}
        aria-busy="true"
        className={REGION_CLASS}
      >
        <div aria-hidden className="min-w-0">
          <Skeleton className="h-4 w-10" />
          <Skeleton className="mt-1 h-9 w-full sm:h-8" />
        </div>
        <div aria-hidden className="min-w-0">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="mt-1 h-9 w-full sm:h-8" />
        </div>
      </div>
    );
  }

  const options = props.options;
  const available = options?.available === true;
  const namedPresets = available ? options.presets : [];
  const filteredPresets = filterPickerItems(namedPresets, searchTerm, (item) => item.name);
  const showInheritRow = options !== undefined && (!options.available || options.inheritAvailable);
  const inheritNote =
    available && options.inheritedPreset !== null
      ? `${copy.parentPresetPrefix}${options.inheritedPreset.name}`
      : copy.parentNoPreset;
  const panelNote =
    options === undefined
      ? null
      : !options.available
        ? copy.presetsUnavailable
        : namedPresets.length === 0
          ? copy.noPresets
          : filteredPresets.length === 0
            ? copy.noPresetMatch
            : null;

  const teamLabel =
    props.teamChoice === 'inherit'
      ? copy.inherit
      : (getById(props.teamChoice)?.name ?? props.teamChoice);
  const parentTeamName = available ? getById(options.parentTeamKind)?.name : undefined;
  const presetLabel =
    props.preset.kind === 'loading'
      ? copy.loadingPresets
      : props.preset.kind === 'inherit'
        ? copy.inherit
        : props.preset.kind === 'none'
          ? copy.none
          : props.preset.name;
  const presetLoading = props.preset.kind === 'loading';

  return (
    <div data-testid="new-ephemeral-choices" className={REGION_CLASS}>
      {/* TEAM FIELD */}
      <div className="min-w-0">
        <p id="new-ephemeral-team-label" className={LABEL_CLASS}>
          {copy.teamLabel}
        </p>
        <div className="mt-1">
          <ResponsivePickerShell
            open={teamOpen}
            onOpenChange={setTeamOpen}
            title={copy.teamLabel}
            align="start"
            contentClassName="w-72"
            disabled={props.disabled}
            trigger={
              <button
                id="new-ephemeral-team"
                type="button"
                disabled={props.disabled}
                aria-label={`${copy.teamLabel}: ${teamLabel}`}
                data-testid="new-ephemeral-team-trigger"
                className={TRIGGER_CLASS}
              >
                <span className="min-w-0 flex-1 truncate text-left">{teamLabel}</span>
                <ChevronDown size={10} aria-hidden className={CHEVRON_CLASS} />
              </button>
            }
          >
            <PickerPanelHeader title={copy.teamLabel} />
            <PickerScrollBody maxHeightClassName="max-h-60">
              <PickerOptionRow
                selected={props.teamChoice === 'inherit'}
                onSelect={() => {
                  setTeamOpen(false);
                  props.onTeamChange('inherit');
                }}
              >
                <span className={ROW_TITLE_CLASS}>{copy.inherit}</span>
                {parentTeamName === undefined ? null : (
                  <span className={ROW_NOTE_CLASS}>
                    {copy.parentTeamPrefix}
                    {parentTeamName}
                  </span>
                )}
              </PickerOptionRow>
              {teams.map((team) => (
                <PickerOptionRow
                  key={team.id}
                  selected={props.teamChoice === team.id}
                  onSelect={() => {
                    setTeamOpen(false);
                    props.onTeamChange(team.id as EphemeralTeamChoice);
                  }}
                >
                  <span className={ROW_TITLE_CLASS}>{team.name}</span>
                  <span className={ROW_NOTE_CLASS}>{team.roles.join(' · ')}</span>
                </PickerOptionRow>
              ))}
            </PickerScrollBody>
          </ResponsivePickerShell>
        </div>
      </div>

      {/* MODEL PRESET FIELD */}
      <div className="min-w-0">
        <p id="new-ephemeral-preset-label" className={LABEL_CLASS}>
          {copy.presetLabel}
        </p>
        <div className="mt-1">
          <ResponsivePickerShell
            open={presetOpen}
            onOpenChange={handleOpenChange}
            title={copy.presetLabel}
            align="start"
            contentClassName="w-72"
            disabled={props.disabled || presetLoading}
            trigger={
              <button
                id="new-ephemeral-preset"
                type="button"
                disabled={props.disabled || presetLoading}
                aria-busy={presetLoading}
                aria-label={`${copy.presetLabel}: ${presetLabel}`}
                data-testid="new-ephemeral-preset-trigger"
                className={TRIGGER_CLASS}
              >
                <span
                  className={
                    props.preset.kind === 'none'
                      ? 'min-w-0 flex-1 truncate text-left text-chatroom-text-muted'
                      : 'min-w-0 flex-1 truncate text-left'
                  }
                >
                  {presetLabel}
                </span>
                <ChevronDown size={10} aria-hidden className={CHEVRON_CLASS} />
              </button>
            }
          >
            <PickerPanelHeader title={copy.presetLabel} />
            {namedPresets.length === 0 ? null : (
              <PickerSearch
                value={searchTerm}
                onChange={setSearchTerm}
                placeholder={copy.searchPlaceholder}
              />
            )}
            <PickerScrollBody maxHeightClassName="max-h-60">
              {showInheritRow ? (
                <PickerOptionRow
                  selected={props.preset.kind === 'inherit'}
                  onSelect={() => {
                    handleOpenChange(false);
                    props.onPresetPick('inherit');
                  }}
                >
                  <span className={ROW_TITLE_CLASS}>{copy.inherit}</span>
                  <span className={ROW_NOTE_CLASS}>{inheritNote}</span>
                </PickerOptionRow>
              ) : null}
              <PickerOptionRow
                selected={props.preset.kind === 'none'}
                onSelect={() => {
                  handleOpenChange(false);
                  props.onPresetPick('none');
                }}
              >
                <span className={ROW_TITLE_CLASS}>{copy.none}</span>
              </PickerOptionRow>
              {filteredPresets.map((item, index) => (
                <PickerOptionRow
                  key={item.presetId}
                  className={index === 0 ? 'border-t border-chatroom-border' : undefined}
                  selected={
                    props.preset.kind === 'preset' && props.preset.presetId === item.presetId
                  }
                  onSelect={() => {
                    handleOpenChange(false);
                    props.onPresetPick(item.presetId);
                  }}
                >
                  <span className={ROW_TITLE_CLASS}>{item.name}</span>
                </PickerOptionRow>
              ))}
              {panelNote === null ? null : (
                <p data-testid="new-ephemeral-preset-note" className={NOTE_CLASS}>
                  {panelNote}
                </p>
              )}
            </PickerScrollBody>
          </ResponsivePickerShell>
        </div>
      </div>
    </div>
  );
}
