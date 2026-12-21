import { isAgentHarness } from '@workspace/backend/src/domain/entities/agent';

import { formatHarnessLabel, getHarnessDisplayName } from '../../types/machine';
import type { AgentHarness, HarnessVersionInfo } from '../../types/machine';
import type { HarnessOption } from '../hooks/useHarnessConfig';

const NATIVE_SDK_HARNESS_NAMES = [
  'pi-sdk',
  'cursor-sdk',
  'opencode-sdk',
  'claude-sdk',
  'deepseek-sdk',
] as const;
const DEFAULT_HARNESS_PREFERENCE = NATIVE_SDK_HARNESS_NAMES;

/** Merge machine.harnessVersions into harness options for consistent labeling. */
export function applyHarnessVersions(
  harnesses: HarnessOption[],
  versions?: Partial<Record<AgentHarness, HarnessVersionInfo>>
): HarnessOption[] {
  if (!versions) return harnesses;
  return harnesses.map((h) => {
    const version = versions[h.name as AgentHarness];
    if (!version) return h;
    return {
      ...h,
      version,
      displayName: formatHarnessLabel(h.name, version),
    };
  });
}

/** Keep only names that are valid agent harnesses. resolveNativeHarnessOptions then selects the native SDK allow-list. */
function filterNativeHarnesses(harnesses: HarnessOption[]): HarnessOption[] {
  return harnesses.filter((h) => isAgentHarness(h.name));
}

/** Static catalog of all native SDK harnesses for the selector while capabilities are loading. */
function getNativeHarnessCatalog(): HarnessOption[] {
  return NATIVE_SDK_HARNESS_NAMES.map((name) => ({
    name,
    displayName: getHarnessDisplayName(name),
    agents: [],
    providers: [],
  }));
}

/**
 * Native harness options for the direct-harness and agentic-query selectors.
 * `reported === undefined` means the capabilities read is still loading: return the catalog.
 * A resolved list returns only the native harnesses the daemon reported, in catalog order,
 * with the catalog display names. The catalog order puts `deepseek-sdk` last.
 */
export function resolveNativeHarnessOptions(
  reported: HarnessOption[] | undefined
): HarnessOption[] {
  const catalog = getNativeHarnessCatalog();
  if (reported === undefined) return catalog;
  const byName = new Map(filterNativeHarnesses(reported).map((h) => [h.name, h]));
  return catalog.flatMap((catalogOption) => {
    const reportedOption = byName.get(catalogOption.name);
    if (!reportedOption) return [];
    return [
      {
        ...catalogOption,
        ...reportedOption,
        displayName: catalogOption.displayName,
      },
    ];
  });
}

/** Pick the preferred default harness from available native options. */
// fallow-ignore-next-line complexity
function selectDefaultHarnessName(harnesses: HarnessOption[]): string {
  for (const preferred of DEFAULT_HARNESS_PREFERENCE) {
    if (harnesses.some((h) => h.name === preferred)) {
      return preferred;
    }
  }
  return harnesses[0]?.name ?? 'pi-sdk';
}

/** Resolve a user-selected harness name against available native options. */
export function resolveSelectedHarnessName(
  harnesses: HarnessOption[],
  harnessName: string
): string {
  if (harnesses.length === 0) return harnessName;
  if (harnesses.some((h) => h.name === harnessName)) return harnessName;
  return selectDefaultHarnessName(harnesses);
}
