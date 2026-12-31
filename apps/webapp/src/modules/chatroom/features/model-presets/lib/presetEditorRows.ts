import { sortAgentRolesByClass } from '@workspace/shared/domain/agent-role';

import type { PresetEditorSeedRow } from '../types/modelPresets';

/** The sidebar sections of the preset editor rows: permanent rows, then ephemeral rows. */
export interface PresetEditorSidebarSections {
  permanentRows: PresetEditorSeedRow[];
  ephemeralRows: PresetEditorSeedRow[];
}

/**
 * Splits rows into the team sidebar's sections: permanent rows keep seed
 * (authored team) order, then ephemeral rows follow `sortAgentRolesByClass`,
 * mirroring `getWorkspaceAgentRoles`. A seed row's `optional` flag marks an
 * ephemeral lifecycle role: `getTeamStructure` sets `optional` exactly when
 * the lifecycle is ephemeral, which is the split the sidebar renders.
 */
export function sectionRowsForSidebarOrder(
  rows: readonly PresetEditorSeedRow[]
): PresetEditorSidebarSections {
  const permanentRows = rows.filter((row) => !row.optional);
  const ephemeralByRole = new Map(
    rows.filter((row) => row.optional).map((row) => [row.role, row] as const)
  );
  const ephemeralRows = sortAgentRolesByClass([...ephemeralByRole.keys()])
    .map((role) => ephemeralByRole.get(role))
    .filter((row): row is PresetEditorSeedRow => row !== undefined);
  return { permanentRows, ephemeralRows };
}

/** Normalizes a raw agent-search string for matching: trim, then lowercase. */
export function normalizeAgentRoleSearch(rawSearch: string): string {
  return rawSearch.trim().toLowerCase();
}

/**
 * Narrows rows to those whose role contains the normalized search query,
 * case-insensitively. An empty query returns every row. Filtering only
 * narrows the presented rows; the caller's rows keep every value, so hidden
 * rows stay submittable on save.
 */
export function filterRowsByRoleSearch(
  rows: readonly PresetEditorSeedRow[],
  normalizedQuery: string
): PresetEditorSeedRow[] {
  if (!normalizedQuery) return [...rows];
  return rows.filter((row) => row.role.toLowerCase().includes(normalizedQuery));
}
