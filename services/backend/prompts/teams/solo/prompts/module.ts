/**
 * Solo's prompt module: the identity, guidance, and team context Solo owns.
 *
 * `teams/registry.ts` consumes this object and stays the only dispatch table.
 */

import { getSoloRoleGuidanceFromContext } from './fromContext';
import { SOLO_ROLE_IDENTITY } from './role-identity';
import { getSoloTeamContext } from './team-context';
import type { TeamPromptModule } from '../../registry';

export const SOLO_PROMPT_MODULE = {
  teamId: 'solo',
  roleIdentity: SOLO_ROLE_IDENTITY,
  getRoleGuidance: getSoloRoleGuidanceFromContext,
  getTeamContext: getSoloTeamContext,
} satisfies TeamPromptModule<'solo'>;
