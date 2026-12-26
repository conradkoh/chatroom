/**
 * Pure rules for the Remote tab: which values it shows, what its labels say, and when its controls
 * are disabled. Each function is small enough to read in one go.
 */

import {
  directHarnessOnlyInstalledNotice,
  isMainRoomHarness,
} from '@workspace/backend/src/domain/entities/agent';

import type { MachineConnectivity } from '../../../../hooks/useDaemonConnectivity';
import { CAPABILITIES_REFRESH_HINT } from '../../direct-harness/components/harness-selectors/select-empty-states';
import { computeRecommendedMachineConfigs } from '../../features/machine-config/lib/computeRecommendedMachineConfigs';
import type { MachineConfigEntry } from '../../features/machine-config/types/machineConfig';
import {
  formatHarnessLabel,
  getHarnessDisplayName,
  type AgentConfig,
  type AgentHarness,
  type HarnessVersionInfo,
} from '../../types/machine';

// ─── Display values ─────────────────────────────────────────────────

export interface RemoteFormValues {
  machineId: string | null;
  harness: AgentHarness | null;
  model: string | null;
  workingDir: string;
}

/** Use the running agent's value while one runs. Otherwise use the form state. */
function pick<T>(running: T | null | undefined, form: T): T {
  return running ?? form;
}

/**
 * What the Remote tab shows. While an agent runs, the display comes from the running config. The
 * form state is preserved and used again once the agent stops.
 */
export function deriveDisplayValues(
  running: AgentConfig | undefined,
  form: RemoteFormValues
): RemoteFormValues {
  if (!running) return form;
  return {
    machineId: pick(running.machineId, form.machineId),
    harness: pick(running.agentType, form.harness),
    model: pick(running.model, form.model),
    workingDir: pick(running.workingDir, form.workingDir),
  };
}

// ─── Empty and disabled states ──────────────────────────────────────

/** Model controls are unavailable without a machine, a harness, and at least one model. */
export function deriveModelUnavailable(
  machineId: string | null,
  harness: AgentHarness | null,
  hasModels: boolean
): boolean {
  return !machineId || !harness || !hasModels;
}

export function deriveHarnessDisabled(
  isBusy: boolean,
  machineId: string | null,
  harnessCount: number
): boolean {
  return isBusy || !machineId || harnessCount === 0;
}

/**
 * True while the model catalog for the displayed model is unresolved: the catalog query is in
 * flight, or machines exist and initialization has not applied the initial selection yet.
 */
export function deriveModelCatalogLoading(args: {
  queryLoading: boolean;
  initialized: boolean;
  hasMachines: boolean;
}): boolean {
  if (args.queryLoading) return true;
  return args.hasMachines && !args.initialized;
}

/** The warning tone applies to a model that the machine filter hides, when models are available. */
export function deriveModelWarning(
  modelUnavailable: boolean,
  isSelectedModelHidden: boolean
): boolean {
  return !modelUnavailable && isSelectedModelHidden;
}

// ─── Visibility ─────────────────────────────────────────────────────

/** A row that is not a setup-wizard row, with no agent running and no machine selected yet. */
function isIdleAndUnselected(args: {
  setupMode: boolean;
  isAgentRunning: boolean;
  selectedMachineId: string | null;
}): boolean {
  return !args.setupMode && !args.isAgentRunning && !args.selectedMachineId;
}

function hasMachinesToPick(args: { connectedCount: number; isLoadingMachines: boolean }): boolean {
  return args.connectedCount > 0 && !args.isLoadingMachines;
}

/** Asks the user to choose a machine, when there are machines but none is selected. */
export function shouldShowSelectHint(args: {
  setupMode: boolean;
  isAgentRunning: boolean;
  selectedMachineId: string | null;
  connectedCount: number;
  isLoadingMachines: boolean;
}): boolean {
  return isIdleAndUnselected(args) && hasMachinesToPick(args);
}

// ─── Favourite toggle ───────────────────────────────────────────────

export function currentIsFavorite(
  entry: MachineConfigEntry | null,
  isFavorite: (entry: MachineConfigEntry) => boolean
): boolean {
  return entry ? isFavorite(entry) : false;
}

// ─── Recommendations ────────────────────────────────────────────────

/** Favourites that the machine can still run, in their stored order. */
function favoriteCandidates(
  favorites: MachineConfigEntry[],
  availableHarnesses: AgentHarness[]
): MachineConfigEntry[] {
  const candidates: MachineConfigEntry[] = [];
  for (const fav of favorites) {
    if (availableHarnesses.includes(fav.agentHarness)) candidates.push(fav);
  }
  return candidates;
}

/** A usage key is `harness|model`. It is a candidate only while its harness is still installed. */
function isUsableUsageKey(
  harness: string | undefined,
  model: string | undefined,
  availableHarnesses: AgentHarness[]
): boolean {
  return !!harness && !!model && availableHarnesses.includes(harness as AgentHarness);
}

function usageCandidates(
  usage: Map<string, number[]>,
  availableHarnesses: AgentHarness[]
): MachineConfigEntry[] {
  const candidates: MachineConfigEntry[] = [];
  for (const key of usage.keys()) {
    const [harness, model] = key.split('|');
    // The guard above proves both parts are set, so the casts are safe.
    if (isUsableUsageKey(harness, model, availableHarnesses)) {
      candidates.push({ agentHarness: harness as AgentHarness, model: model as string });
    }
  }
  return candidates;
}

/** The recommended configs for the scope: favourites, the current config, and recent usage. */
export function deriveRecommendedConfigs(args: {
  scopeKey: string | undefined;
  usage: Map<string, number[]>;
  favorites: MachineConfigEntry[];
  availableHarnesses: AgentHarness[];
  displayHarness: AgentHarness | null;
  displayModel: string | null;
}): MachineConfigEntry[] {
  if (!args.scopeKey) return [];
  const candidates = favoriteCandidates(args.favorites, args.availableHarnesses);
  if (args.displayHarness && args.displayModel) {
    candidates.push({ agentHarness: args.displayHarness, model: args.displayModel });
  }
  candidates.push(...usageCandidates(args.usage, args.availableHarnesses));
  const mainRoomCandidates = candidates.filter((c) => isMainRoomHarness(c.agentHarness));
  return computeRecommendedMachineConfigs(args.usage, args.favorites, mainRoomCandidates);
}

/** Whether the machine's daemon reports itself connected. */
export function isDaemonConnected(
  connectivity: Map<string, MachineConnectivity> | undefined,
  machineId: string
): boolean {
  return connectivity?.get(machineId)?.connected === true;
}

// ─── Harness trigger ────────────────────────────────────────────────

/** Placeholder while the machine harness report is unresolved. */
const HARNESSES_PENDING_LABEL = 'Loading harnesses…';

/** Note under a locked picker row for an installed direct-harness-only harness. */
export const DIRECT_HARNESS_ONLY_ROW_NOTE = 'Direct-harness sessions only';

export interface HarnessTriggerState {
  text: string;
  title: string;
  ariaLabel: string;
}

function selectHarnessTrigger(text: string): HarnessTriggerState {
  return { text, title: 'Select Harness', ariaLabel: 'Select Harness' };
}

/** The trigger when no harness is selected: a choice, a locked name, or an empty list. */
function unselectedTrigger(args: {
  directHarnessOnly: readonly AgentHarness[];
  hasSelectable: boolean;
}): HarnessTriggerState {
  if (args.hasSelectable) return selectHarnessTrigger('Harness...');
  const names = args.directHarnessOnly.map((h) => getHarnessDisplayName(h));
  const notice = directHarnessOnlyInstalledNotice(names);
  if (notice === null) {
    return {
      text: 'Harness...',
      title: CAPABILITIES_REFRESH_HINT,
      ariaLabel: 'No harnesses available',
    };
  }
  return {
    text: names.join(', '),
    title: notice,
    ariaLabel: `${names.join(', ')}, ${DIRECT_HARNESS_ONLY_ROW_NOTE.toLowerCase()}`,
  };
}

/**
 * The harness trigger's text and accessible attributes. A pending list is not an empty one, and an
 * installed direct-harness-only harness is neither selectable nor absent.
 */
export function resolveHarnessTrigger(args: {
  pending: boolean;
  selected: AgentHarness | null;
  versions: Partial<Record<AgentHarness, HarnessVersionInfo>>;
  directHarnessOnly: readonly AgentHarness[];
  /** True when the machine offers at least one selectable main-room harness. */
  hasSelectable: boolean;
}): HarnessTriggerState {
  if (args.pending) return selectHarnessTrigger(HARNESSES_PENDING_LABEL);
  if (args.selected) {
    return selectHarnessTrigger(formatHarnessLabel(args.selected, args.versions[args.selected]));
  }
  return unselectedTrigger(args);
}

// ─── Harness model hint ─────────────────────────────────────────────

/** The sentence a harness needs when this machine reports no models for it. */
function missingModelsHint(harness: AgentHarness, remedy: string): string {
  return `${getHarnessDisplayName(harness)} has no models on this machine. ${remedy}`;
}

/**
 * The harnesses this machine may advertise with an empty model catalog, with the remedy its turn
 * refusal explains. A harness absent here either has models or needs a fix that has its own refusal.
 */
const MISSING_MODELS_HINT: ReadonlyMap<AgentHarness, string> = new Map<AgentHarness, string>([
  [
    'opencode-sdk',
    missingModelsHint('opencode-sdk', 'A turn needs the `opencode` CLI installed here.'),
  ],
  [
    'pi-sdk',
    missingModelsHint(
      'pi-sdk',
      'A turn needs a Pi provider signed in here: run `pi auth login <provider>`.'
    ),
  ],
]);

/** The remedy for a selected harness with no models. No harness selected means no hint. */
function missingModelsHintFor(harness: AgentHarness | null): string | undefined {
  return harness ? MISSING_MODELS_HINT.get(harness) : undefined;
}

/**
 * Why the selected harness has no models on this machine, or null when it has models or the
 * catalog is still loading.
 */
export function harnessModelHint(args: {
  harness: AgentHarness | null;
  hasModels: boolean;
  modelsLoading: boolean;
}): string | null {
  if (args.modelsLoading) return null;
  const hint = args.hasModels ? undefined : missingModelsHintFor(args.harness);
  return hint ?? null;
}
