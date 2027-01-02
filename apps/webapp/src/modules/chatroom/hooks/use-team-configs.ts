/**
 * Centralised access to UI team configuration.
 *
 * Single source of truth for which teams appear in pickers.
 * Backed by TEAMS_CONFIG from config/teams.ts.
 *
 * @see apps/webapp/src/modules/chatroom/config/teams.ts
 * @see apps/webapp/src/modules/chatroom/config/teams.spec.ts
 */

import {
  SELECTABLE_TEAM_PRESET_IDS,
  type SelectableTeamPresetId,
} from '@workspace/shared/domain/team-kind';
import { useMemo } from 'react';

import { TEAMS_CONFIG } from '../config/teams';

export interface TeamConfigEntry {
  id: SelectableTeamPresetId;
  name: string;
  description: string;
  roles: string[];
  entryPoint: string;
}

/**
 * Hook returning the UI-visible team configurations.
 *
 * - `teams`: ordered array (SELECTABLE_TEAM_PRESET_IDS order).
 * - `defaultTeamId`: the default team kind.
 * - `getById`: lookup helper.
 */
export function useTeamConfigs() {
  return useMemo(() => {
    const teams: readonly TeamConfigEntry[] = SELECTABLE_TEAM_PRESET_IDS.map((id) => {
      const data = TEAMS_CONFIG.teams[id];
      return {
        id,
        name: data.name,
        description: data.description,
        roles: data.roles,
        entryPoint: data.entryPoint,
      };
    });

    const map = new Map<string, TeamConfigEntry>(teams.map((t) => [t.id, t]));

    return {
      teams,
      defaultTeamId: TEAMS_CONFIG.defaultTeam,
      getById: (id: string) => map.get(id),
    };
  }, []);
}
