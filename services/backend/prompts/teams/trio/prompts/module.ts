/**
 * Trio's prompt module: the identity, guidance, and team context Trio owns.
 *
 * `teams/registry.ts` consumes this object and stays the only dispatch table.
 */

import { getTrioRoleGuidanceFromContext } from './fromContext';
import { TRIO_ROLE_IDENTITY } from './role-identity';
import { getTrioTeamContext } from './team-context';
import type { TeamPromptModule } from '../../registry';

export const TRIO_PROMPT_MODULE = {
  teamId: 'trio',
  roleIdentity: TRIO_ROLE_IDENTITY,
  getRoleGuidance: getTrioRoleGuidanceFromContext,
  getTeamContext: getTrioTeamContext,
} satisfies TeamPromptModule<'trio'>;
