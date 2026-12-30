/**
 * Pure partitioning and copy for applying a model preset during setup.
 *
 * The setup step owns the preset pick locally: cards keep their own harness and
 * model selection and report upward, so this module only decides which preset
 * entries may be pushed into matching cards and how the result is described.
 * A preset entry applies only when the locked machine reports its harness and
 * offers its (trimmed) model. Anything else keeps the card's current setup.
 */

export interface SetupPresetEntryInput {
  role: string;
  agentHarness: string;
  model: string;
}

export interface SetupPresetOverride {
  agentHarness: string;
  model: string;
  nonce: number;
}

export interface SetupPresetPartition {
  /** Entries to push into cards, in rolesToShow order. Role uses rolesToShow casing. */
  overrides: { role: string; agentHarness: string; model: string }[];
  appliedRoles: string[];
  /** In-team roles whose harness or model is unavailable on the locked machine. */
  unavailableRoles: string[];
  /** Preset entry roles that are not in rolesToShow. */
  ignoredEntryRoles: string[];
  /** rolesToShow roles with no preset entry. */
  omittedRoles: string[];
}

function roleKey(role: string): string {
  return role.trim().toLowerCase();
}

/** The rolesToShow casing for a role, matched case-insensitively after trimming. */
function canonicalRole(role: string, rolesToShow: readonly string[]): string | null {
  const key = roleKey(role);
  return rolesToShow.find((candidate) => roleKey(candidate) === key) ?? null;
}

// fallow-ignore-next-line complexity
export function partitionSetupPresetEntries(args: {
  entries: readonly SetupPresetEntryInput[];
  /** Failed plan slots already split by caller: role_not_in_team goes to ignored, others to unavailable. */
  ignoredRoles: readonly string[];
  unavailableRoles: readonly string[];
  rolesToShow: readonly string[];
  reportedHarnesses: readonly string[];
  modelsByHarness: Readonly<Record<string, readonly string[]>>;
}): SetupPresetPartition {
  const { entries, rolesToShow, reportedHarnesses, modelsByHarness } = args;

  const ignoredEntryRoles: string[] = [...args.ignoredRoles];
  const ignoredKeys = new Set(ignoredEntryRoles.map(roleKey));
  const unavailableKeys = new Set<string>();

  // Caller-split failed slots: in-team roles are unavailable; roles outside the
  // setup team are ignored (defensive merge with the entry scan below).
  for (const role of args.unavailableRoles) {
    const canonical = canonicalRole(role, rolesToShow);
    if (canonical) {
      unavailableKeys.add(roleKey(canonical));
    } else if (!ignoredKeys.has(roleKey(role))) {
      ignoredEntryRoles.push(role);
      ignoredKeys.add(roleKey(role));
    }
  }

  const entryKeys = new Set<string>();
  const applicable = new Map<string, { role: string; agentHarness: string; model: string }>();

  for (const entry of entries) {
    const canonical = canonicalRole(entry.role, rolesToShow);
    if (!canonical) {
      if (!ignoredKeys.has(roleKey(entry.role))) {
        ignoredEntryRoles.push(entry.role);
        ignoredKeys.add(roleKey(entry.role));
      }
      continue;
    }
    const key = roleKey(canonical);
    entryKeys.add(key);
    if (unavailableKeys.has(key)) continue;

    const model = entry.model.trim();
    const harnessReported = reportedHarnesses.includes(entry.agentHarness);
    const catalog = (modelsByHarness[entry.agentHarness] ?? []).map((offered) => offered.trim());
    if (!harnessReported || !catalog.includes(model)) {
      unavailableKeys.add(key);
      continue;
    }
    applicable.set(key, { role: canonical, agentHarness: entry.agentHarness, model });
  }

  // Roles with a preset entry that failed at the plan stage have an entry too.
  for (const key of unavailableKeys) entryKeys.add(key);

  const overrides = rolesToShow
    .map((role) => applicable.get(roleKey(role)))
    .filter((entry): entry is { role: string; agentHarness: string; model: string } => !!entry);
  const unavailableRoles = rolesToShow.filter((role) => unavailableKeys.has(roleKey(role)));
  const omittedRoles = rolesToShow.filter((role) => !entryKeys.has(roleKey(role)));

  return {
    overrides,
    appliedRoles: overrides.map((entry) => entry.role),
    unavailableRoles,
    ignoredEntryRoles,
    omittedRoles,
  };
}

// fallow-ignore-next-line complexity
export function describeSetupPresetResult(args: {
  presetName: string;
  partition: SetupPresetPartition;
  totalRoles: number;
}): { tone: 'success' | 'warning' | 'error'; message: string } {
  const { presetName, partition, totalRoles } = args;
  const applied = partition.overrides.length;

  const sentences: string[] = [];
  if (applied === 0) {
    sentences.push(`Preset "${presetName}" could not be applied to any agent.`);
  } else if (applied === totalRoles) {
    sentences.push(`Preset "${presetName}" applied to all ${totalRoles} agents.`);
  } else {
    sentences.push(`Preset "${presetName}" applied to ${applied} of ${totalRoles} agents.`);
  }
  if (partition.omittedRoles.length > 0) {
    sentences.push(
      `Agents not in this preset kept their current setup: ${partition.omittedRoles.join(', ')}.`
    );
  }
  if (partition.unavailableRoles.length > 0) {
    sentences.push(
      `Agents that cannot use this preset on this machine kept their current setup: ${partition.unavailableRoles.join(', ')}.`
    );
  }
  if (partition.ignoredEntryRoles.length > 0) {
    sentences.push(
      `Preset entries for roles outside this team were ignored: ${partition.ignoredEntryRoles.join(', ')}.`
    );
  }

  const tone =
    applied === 0
      ? 'error'
      : partition.unavailableRoles.length === 0 && partition.ignoredEntryRoles.length === 0
        ? 'success'
        : 'warning';

  return { tone, message: sentences.join(' ') };
}

// fallow-ignore-next-line complexity
export function isSetupPresetModified(args: {
  appliedEntries: readonly { role: string; agentHarness: string; model: string }[];
  roleConfigs: ReadonlyMap<string, { harness: string; model: string }>;
}): boolean {
  const { appliedEntries, roleConfigs } = args;
  for (const entry of appliedEntries) {
    const key = roleKey(entry.role);
    const config =
      roleConfigs.get(entry.role) ??
      roleConfigs.get(key) ??
      [...roleConfigs.entries()].find(([candidate]) => roleKey(candidate) === key)?.[1];
    if (!config) return true;
    if (config.harness !== entry.agentHarness) return true;
    if (config.model.trim() !== entry.model.trim()) return true;
  }
  return false;
}
