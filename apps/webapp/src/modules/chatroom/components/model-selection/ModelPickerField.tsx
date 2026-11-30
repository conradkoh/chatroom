'use client';

import { MODEL_PICKER_PANEL_WIDTH } from './constants';
import { ModelSelect } from './ModelSelect';
import type { ModelSelectTriggerVariant } from './types';
import { useHarnessModelPicker } from './useHarnessModelPicker';

import { cn } from '@/lib/utils';

export interface ModelPickerFieldProps {
  machineId: string | null | undefined;
  harness: string | null | undefined;
  availableModels: string[];
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  triggerVariant?: ModelSelectTriggerVariant;
  allowDeselect?: boolean;
  /**
   * Trigger label override. Wins over the built-in strings, so a caller can say "loading" instead
   * of asserting "no models". When omitted, an empty catalog reads `No models available` and a
   * populated one falls through to `ModelSelect`'s `Model...`.
   */
  placeholder?: string;
  className?: string;
}

export function ModelPickerField({
  machineId,
  harness,
  availableModels,
  value,
  onValueChange,
  disabled = false,
  triggerVariant = 'chatroom',
  allowDeselect = false,
  placeholder,
  className,
}: ModelPickerFieldProps) {
  const { modelFilter, modelGroups, isSelectedModelHidden } = useHarnessModelPicker({
    machineId,
    harness,
    availableModels,
    selectedModel: value,
  });

  const resolvedPlaceholder =
    placeholder ??
    (!machineId || !harness || modelGroups.length === 0 ? 'No models available' : undefined);

  return (
    <div className={cn('flex items-center gap-2', className)}>
      <div className="flex-1 min-w-0">
        <ModelSelect
          groups={modelGroups}
          value={value}
          onValueChange={onValueChange}
          isHidden={modelFilter.isHidden}
          disabled={disabled || !machineId || !harness}
          triggerVariant={triggerVariant}
          contentClassName={MODEL_PICKER_PANEL_WIDTH}
          selectedHidden={isSelectedModelHidden}
          filter={modelFilter.filter}
          allowDeselect={allowDeselect}
          placeholder={resolvedPlaceholder}
        />
      </div>
    </div>
  );
}
