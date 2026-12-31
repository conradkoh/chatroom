'use client';

import { useCallback, useMemo } from 'react';

import { findModelLabel, groupProviderOptions } from './modelGroups';
import { getHarnessModelLabel, getUnresolvedHarnessModelLabel, harnessModelKey } from './modelKeys';
import type { ModelGroup, ModelTriggerLabel } from './types';
import type { ProviderOption } from '../../direct-harness/components/harness-selectors/types';
import { isLocalGatewayModel } from '../../utils/modelProviders';

export interface UseHarnessModelSelectResult {
  groups: ModelGroup[];
  selectedUnavailable: boolean;
  getTriggerLabel: (groups: ModelGroup[], value: string) => ModelTriggerLabel | undefined;
}

function resolveHarnessTriggerLabel(
  providers: ProviderOption[],
  groups: ModelGroup[],
  val: string
): string | undefined {
  if (!val) return undefined;
  return (
    getHarnessModelLabel(providers, val) ??
    findModelLabel(groups, val) ??
    getUnresolvedHarnessModelLabel(val)
  );
}

/**
 * Shared harness model-select state for the selector bars.
 *
 * Both bars group the provider catalog the same way, flag a local-gateway
 * selection that the catalog cannot resolve as unavailable, and resolve the
 * trigger label through the harness catalog before the grouped-models and
 * unresolved fallbacks.
 */
export function useHarnessModelSelect(
  providers: ProviderOption[],
  selectedModel: string
): UseHarnessModelSelectResult {
  const groups = useMemo(
    () => groupProviderOptions(providers, { modelKey: harnessModelKey }),
    [providers]
  );

  const selectedUnavailable =
    isLocalGatewayModel(selectedModel) && getHarnessModelLabel(providers, selectedModel) === null;

  const getTriggerLabel = useCallback(
    (_groups: ModelGroup[], val: string): ModelTriggerLabel | undefined => {
      const label = resolveHarnessTriggerLabel(providers, _groups, val);
      return label ? { label } : undefined;
    },
    [providers]
  );

  return { groups, selectedUnavailable, getTriggerLabel };
}
