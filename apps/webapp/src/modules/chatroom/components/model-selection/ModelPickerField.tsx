'use client';

import { MODEL_PICKER_PANEL_WIDTH } from './constants';
import { findModelLabel, getModelFirstTriggerLabel } from './modelGroups';
import { getUnresolvedHarnessModelLabel } from './modelKeys';
import { ModelSelect } from './ModelSelect';
import type { ModelGroup, ModelSelectTriggerVariant } from './types';
import { useHarnessModelPicker } from './useHarnessModelPicker';
import { getGatewayModelAvailability } from '../../utils/modelProviders';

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
  /** The machine model catalog is still resolving, so availability is not known yet. */
  isLoading?: boolean;
  /**
   * Trigger label override. While `isLoading` is true it replaces the loading label; once settled
   * it wins over the built-in strings. When omitted, a loading catalog reads `Loading models…`,
   * an empty settled catalog reads `No models available`, and a populated one falls through to
   * `ModelSelect`'s `Model...`.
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
  isLoading = false,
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
    (!isLoading && (!machineId || !harness || modelGroups.length === 0)
      ? 'No models available'
      : undefined);

  const selectedUnavailable =
    getGatewayModelAvailability(value, availableModels, isLoading) === 'unavailable';

  const getFullSelectedLabel = (groups: ModelGroup[], val: string) =>
    val ? (findModelLabel(groups, val) ?? getUnresolvedHarnessModelLabel(val)) : undefined;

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
          isLoading={isLoading}
          selectedHidden={isSelectedModelHidden}
          selectedUnavailable={selectedUnavailable}
          getTriggerLabel={(groups, val) => {
            const fullLabel = getFullSelectedLabel(groups, val);
            return fullLabel ? getModelFirstTriggerLabel(fullLabel) : undefined;
          }}
          getTriggerFullLabel={getFullSelectedLabel}
          filter={modelFilter.filter}
          allowDeselect={allowDeselect}
          placeholder={resolvedPlaceholder}
        />
      </div>
    </div>
  );
}
