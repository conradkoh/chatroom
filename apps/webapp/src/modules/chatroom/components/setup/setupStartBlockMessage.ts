/**
 * Why the setup wizard's Start Agents cannot proceed. A pure derivation: the step renders the
 * result and owns nothing but the state that holds it.
 *
 * A machine-level cause wins over the role list, because naming roles the user cannot configure is
 * a dead end: with no harness there is no picker to use, with only a direct-harness-only harness
 * there is no main-room choice, and with no model in any catalog there is nothing to choose. While
 * either query is still loading the answer is unknown, so the role list is shown instead of a
 * false machine diagnosis.
 */

import {
  directHarnessOnlyInstalledNotice,
  filterDirectHarnessOnlyHarnesses,
  filterMainRoomHarnesses,
} from '@workspace/backend/src/domain/entities/agent';

import { getHarnessDisplayName, type AgentHarness } from '../../types/machine';

export type SetupStartBlockKind = 'roles' | 'no-harness' | 'direct-harness-only' | 'no-models';

export interface SetupStartBlockInput {
  /** Permanent roles with no harness/model yet. */
  missingRoles: readonly string[];
  /** The harnesses the locked machine reports, before the main-room filter. */
  reportedHarnesses: readonly AgentHarness[];
  /** The locked machine's model catalog, keyed by harness name. */
  modelsByHarness: Readonly<Record<string, readonly string[] | undefined>>;
  harnessesLoading: boolean;
  modelsLoading: boolean;
  /** Display name of the machine the step is locked to. */
  machineName: string;
}

export interface SetupStartBlock {
  kind: SetupStartBlockKind;
  message: string;
}

/** The machine has no harness installed, and its list has settled. */
function noHarnessBlock(input: SetupStartBlockInput): SetupStartBlock | null {
  if (input.harnessesLoading || input.reportedHarnesses.length > 0) return null;
  return {
    kind: 'no-harness',
    message: `No agent harness is installed on ${input.machineName}. Install one, then refresh the machine's capabilities.`,
  };
}

/** The machine reports only harnesses that run direct-harness sessions. */
function directHarnessOnlyBlock(input: SetupStartBlockInput): SetupStartBlock | null {
  if (input.harnessesLoading) return null;
  if (filterMainRoomHarnesses(input.reportedHarnesses).length > 0) return null;
  const directOnly = filterDirectHarnessOnlyHarnesses(input.reportedHarnesses);
  if (directOnly.length === 0) return null;
  const notice = directHarnessOnlyInstalledNotice(
    directOnly.map((h) => getHarnessDisplayName(h)),
    input.machineName
  );
  return {
    kind: 'direct-harness-only',
    message: `${notice} Install a main-room harness, then refresh the machine's capabilities.`,
  };
}

/** Every offered harness has an empty catalog, and both queries have settled. */
function noModelsBlock(input: SetupStartBlockInput): SetupStartBlock | null {
  if (input.harnessesLoading || input.modelsLoading) return null;
  const anyHarnessHasModels = filterMainRoomHarnesses(input.reportedHarnesses).some(
    (harness) => (input.modelsByHarness[harness]?.length ?? 0) > 0
  );
  if (anyHarnessHasModels) return null;
  return {
    kind: 'no-models',
    message: `No models are available on ${input.machineName}. Refresh the machine's capabilities.`,
  };
}

/** The role list: the fallback when the machine can still be configured by hand. */
function rolesBlock(input: SetupStartBlockInput): SetupStartBlock {
  return {
    kind: 'roles',
    message: `Select harness and model for: ${input.missingRoles.join(', ')}`,
  };
}

/** The machine-level causes, in precedence order, before the role list. */
const BLOCK_DERIVATIONS = [noHarnessBlock, directHarnessOnlyBlock, noModelsBlock] as const;

export function setupStartBlockMessage(input: SetupStartBlockInput): SetupStartBlock | null {
  if (input.missingRoles.length === 0) return null;
  for (const derive of BLOCK_DERIVATIONS) {
    const candidate = derive(input);
    if (candidate) return candidate;
  }
  return rolesBlock(input);
}
