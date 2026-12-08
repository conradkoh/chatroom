import type { BuiltinTeamRole } from '@workspace/shared/domain/agent-role';
import type { TeamPresetId } from '@workspace/shared/domain/team-presets';

import { resolveFallbackRoleIdentity } from '../role-identity-fallback';
import type { RoleIdentity } from '../types/role-identity';
import type { SelectorContext } from '../types/sections';
import { CUSTOM_TEAM_ROLE_IDENTITY } from './custom/prompts/role-identity';
import { DUO_PROMPT_MODULE } from './duo/prompts/module';
import { SOLO_PROMPT_MODULE } from './solo/prompts/module';
import { TRIO_PROMPT_MODULE } from './trio/prompts/module';
import { TRIO_V2_PROMPT_MODULE } from './trio-v2/prompts/module';

/** The one architecture gate definition, re-exported for base guidance outside `teams/`. */
export { ARCHITECTURE_GATE } from './entry-point-coordination-gates';

// Legacy compatibility: `cli/roles/planner.ts` reaches the roster-derived composition
// section through this registry, the only outside-to-team edge the isolation guard allows.
export { getTeamCompositionSection } from './legacy-team-composition';

// Legacy compatibility: `cli/roles/planner.ts` selects between these leaves at runtime and
// may reach team code only through this registry (team-isolation rule 2).
export {
  getDuoDelegationAndDecomposition,
  getDuoDelegationGuidelines,
} from './duo/prompts/delegation';
export { getPlannerPlusBuilderOperatingModel } from './duo/prompts/operating-model';
export { getPlannerSoloOperatingModel } from './solo/prompts/operating-model';

/**
 * Everything a preset team owns. Dispatch sites read this table and nothing else.
 *
 * Each preset declares its own module object, so this interface is the compiler-enforced
 * ownership contract every preset satisfies.
 */
export interface TeamPromptModule<T extends TeamPresetId> {
  readonly teamId: T;
  readonly roleIdentity: { readonly [R in BuiltinTeamRole<T>]: RoleIdentity };
  /** Team guidance for the roles it handles. `null` means the base guidance applies. */
  readonly getRoleGuidance: (ctx: SelectorContext) => string | null;
  /** Team context block. `''` means the team-context section renders nothing. */
  readonly getTeamContext: (ctx: SelectorContext) => string;
}

export const TEAM_PROMPT_MODULES = {
  duo: DUO_PROMPT_MODULE,
  solo: SOLO_PROMPT_MODULE,
  trio: TRIO_PROMPT_MODULE,
  'trio-v2': TRIO_V2_PROMPT_MODULE,
} satisfies { [T in TeamPresetId]: TeamPromptModule<T> };

type IdentityTable = Readonly<Partial<Record<string, RoleIdentity>>>;

function ownIdentity(table: IdentityTable, role: string): RoleIdentity | undefined {
  return Object.prototype.hasOwnProperty.call(table, role) ? table[role] : undefined;
}

/** True when `team` names a preset team. Prototype keys are not preset teams. */
export function isPresetTeam(team: string): team is TeamPresetId {
  return Object.prototype.hasOwnProperty.call(TEAM_PROMPT_MODULES, team);
}

/**
 * Resolve a role's title and description.
 * 1. A preset team that owns the role → that team's entry, by reference.
 * 2. Otherwise → the frozen legacy catalogue (unknown/custom teams, roles outside the preset).
 * 3. Otherwise → the shared fallback (custom `tester`, ephemeral/retired roles, generic text).
 */
export function resolveRoleIdentity(ctx: Pick<SelectorContext, 'team' | 'role'>): RoleIdentity {
  const role = ctx.role.toLowerCase();
  if (isPresetTeam(ctx.team)) {
    const owned = ownIdentity(TEAM_PROMPT_MODULES[ctx.team].roleIdentity, role);
    if (owned) return owned;
  }
  return ownIdentity(CUSTOM_TEAM_ROLE_IDENTITY, role) ?? resolveFallbackRoleIdentity(ctx.role);
}
