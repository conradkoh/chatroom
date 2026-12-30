'use client';

import { AlertCircle, ChevronDown } from 'lucide-react';
import { useState } from 'react';

import { MODEL_PICKER_SCROLL_MAX_H, MODELS_LOADING_LABEL } from './constants';
import { findModelLabel, hasVisibleModels } from './modelGroups';
import { ModelPickerMeta } from './ModelPickerMeta';
import { ModelSelectList } from './ModelSelectList';
import type { ModelGroup, ModelSelectTriggerVariant, ModelFilterState } from './types';
import {
  ResponsivePickerShell,
  PickerSearch,
  PickerScrollBody,
  usePickerSearchState,
} from '../picker';
import {
  pickerTriggerClassName,
  pickerTriggerChevronClassName,
  PICKER_TRIGGER_CHEVRON_SIZE,
} from '../picker/pickerTriggerStyles';

export interface ModelSelectProps {
  groups: ModelGroup[];
  value: string;
  onValueChange: (value: string) => void;
  isHidden?: (value: string) => boolean;
  disabled?: boolean;
  placeholder?: string;
  title?: string;
  contentClassName?: string;
  triggerVariant?: ModelSelectTriggerVariant;
  /** The model catalog is still resolving, so availability is not known yet. */
  isLoading?: boolean;
  selectedHidden?: boolean;
  selectedUnavailable?: boolean;
  filter?: ModelFilterState | null;
  allowDeselect?: boolean;
  emptyLabel?: string;
  /** Override trigger label lookup. Defaults to findModelLabel. */
  getTriggerLabel?: (groups: ModelGroup[], value: string) => string | undefined;
  /**
   * Full selected label for the trigger `title` and accessible name. Defaults to the trigger
   * label. Pass this when the visible trigger label is a shortened form of the full label.
   */
  getTriggerFullLabel?: (groups: ModelGroup[], value: string) => string | undefined;
}

export function ModelSelect({
  groups,
  value,
  onValueChange,
  isHidden,
  disabled = false,
  placeholder,
  title = 'Select model',
  contentClassName,
  triggerVariant = 'harness',
  isLoading = false,
  selectedHidden = false,
  selectedUnavailable = false,
  filter,
  allowDeselect = true,
  emptyLabel,
  getTriggerLabel,
  getTriggerFullLabel,
}: ModelSelectProps) {
  const [open, setOpen] = useState(false);
  const { searchTerm, setSearchTerm, handleOpenChange } = usePickerSearchState(setOpen);

  const selectedLabel = getTriggerLabel?.(groups, value) ?? findModelLabel(groups, value);
  const fullSelectedLabel = getTriggerFullLabel?.(groups, value) ?? selectedLabel;
  const anyVisible = hasVisibleModels(groups, isHidden);
  const isDisabled = isLoading || !anyVisible || disabled;
  const loadingLabel = placeholder ?? MODELS_LOADING_LABEL;
  const triggerLabel = isLoading
    ? loadingLabel
    : (selectedLabel ?? placeholder ?? (anyVisible ? 'Model...' : (emptyLabel ?? 'No models yet')));
  const triggerTitle = isLoading
    ? loadingLabel
    : anyVisible
      ? fullSelectedLabel
        ? `Select model: ${fullSelectedLabel}`
        : 'Select model'
      : 'No models available yet';
  const showUnavailable = selectedUnavailable && !isLoading;

  const trigger =
    triggerVariant === 'harness' ? (
      <button
        type="button"
        disabled={isDisabled}
        className={pickerTriggerClassName}
        title={triggerTitle}
        aria-label={triggerTitle}
      >
        <span className="truncate">{triggerLabel}</span>
        {showUnavailable ? (
          <AlertCircle
            size={12}
            className="text-chatroom-status-warning shrink-0"
            aria-label="Selected model is unavailable — check the AI Gateway or choose another model"
          />
        ) : null}
        <ChevronDown size={PICKER_TRIGGER_CHEVRON_SIZE} className={pickerTriggerChevronClassName} />
      </button>
    ) : (
      <button
        type="button"
        disabled={isDisabled}
        className="w-full bg-chatroom-bg-tertiary border border-chatroom-border text-[10px] font-bold uppercase tracking-wider text-chatroom-text-primary px-2 py-1.5 h-auto cursor-pointer hover:border-chatroom-border-strong focus:outline-none focus:border-chatroom-accent disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-between"
        title={triggerTitle}
        aria-label={triggerTitle}
      >
        <span className="truncate">{triggerLabel}</span>
        <ModelPickerMeta
          isSelectedModelHidden={selectedHidden}
          isSelectedModelUnavailable={showUnavailable}
          filter={filter}
          showChevron
          chevronSize={10}
        />
      </button>
    );

  const resolvedContentClassName =
    contentClassName ?? (triggerVariant === 'harness' ? 'w-72' : undefined);

  return (
    <ResponsivePickerShell
      open={open}
      onOpenChange={handleOpenChange}
      disabled={isDisabled}
      title={title}
      align="start"
      contentClassName={resolvedContentClassName}
      trigger={trigger}
    >
      <PickerSearch value={searchTerm} onChange={setSearchTerm} placeholder="Search models…" />
      <PickerScrollBody maxHeightClassName={MODEL_PICKER_SCROLL_MAX_H}>
        <ModelSelectList
          groups={groups}
          value={value}
          onValueChange={onValueChange}
          onClose={() => handleOpenChange(false)}
          isHidden={isHidden}
          searchTerm={searchTerm}
          allowDeselect={allowDeselect}
        />
      </PickerScrollBody>
    </ResponsivePickerShell>
  );
}
