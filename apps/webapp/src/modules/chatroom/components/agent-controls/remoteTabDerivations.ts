/**
 * Pure rules for the Remote tab: which values it shows, what its labels say, and when its controls
 * are disabled. Each function is small enough to read in one go.
 */

import type { MachineConnectivity } from '../../../../hooks/useDaemonConnectivity';
import { computeRecommendedMachineConfigs } from '../../features/machine-config/lib/computeRecommendedMachineConfigs';
import type { MachineConfigEntry } from '../../features/machine-config/types/machineConfig';
import { getHarnessDisplayName, type AgentConfig, type AgentHarness } from '../../types/machine';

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
  return computeRecommendedMachineConfigs(args.usage, args.favorites, candidates);
}

/** Whether the machine's daemon reports itself connected. */
export function isDaemonConnected(
  connectivity: Map<string, MachineConnectivity> | undefined,
  machineId: string
): boolean {
  return connectivity?.get(machineId)?.connected === true;
}

// ─── Room-only harness ──────────────────────────────────────────────

/** The sentence a room-image harness needs when this machine cannot run it in a main room. */
function mainRoomHint(harness: AgentHarness, remedy: string): string {
  return `${getHarnessDisplayName(harness)} runs in breakout rooms on this machine. ${remedy}`;
}

/**
 * The harnesses the room image ships that this machine may not be able to run in a main room, with
 * the hint its turn refusal explains. A harness absent here either runs from this machine directly
 * or needs a fix that already has its own refusal.
 */
const MAIN_ROOM_HINT: ReadonlyMap<AgentHarness, string> = new Map<AgentHarness, string>([
  [
    'opencode-sdk',
    mainRoomHint('opencode-sdk', 'A main-room turn needs the `opencode` CLI installed here.'),
  ],
  [
    'pi-sdk',
    mainRoomHint(
      'pi-sdk',
      'A main-room turn needs a Pi provider signed in here: run `pi auth login <provider>`.'
    ),
  ],
]);

/** The main-room hint for a selected harness. No harness selected means no hint. */
function mainRoomHintFor(harness: AgentHarness | null): string | undefined {
  return harness ? MAIN_ROOM_HINT.get(harness) : undefined;
}

/**
 * Why a room-image harness cannot run here, or null when it can. The machine advertises the
 * harness because the room image ships it, while its main-room model catalog is empty — the same
 * fact the turn refusal states. In a room the harness runs from the image, so there is no hint.
 */
export function roomOnlyHarnessHint(args: {
  harness: AgentHarness | null;
  hasModels: boolean;
  isBreakoutRoom: boolean;
}): string | null {
  const hint = args.isBreakoutRoom || args.hasModels ? undefined : mainRoomHintFor(args.harness);
  return hint ?? null;
}
