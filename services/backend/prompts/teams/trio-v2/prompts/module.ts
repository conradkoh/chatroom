/**
 * Trio v2's prompt module: the identity, guidance, and team context Trio v2 owns.
 *
 * `teams/registry.ts` consumes this object and stays the only dispatch table.
 */

import { getTrioV2RoleGuidanceFromContext } from './fromContext';
import { TRIO_V2_ROLE_IDENTITY } from './role-identity';
import { getTrioV2TeamContext } from './team-context';
import type { TeamPromptModule } from '../../registry';

export const TRIO_V2_PROMPT_MODULE = {
  teamId: 'trio-v2',
  roleIdentity: TRIO_V2_ROLE_IDENTITY,
  getRoleGuidance: getTrioV2RoleGuidanceFromContext,
  getTeamContext: getTrioV2TeamContext,
} satisfies TeamPromptModule<'trio-v2'>;
