/**
 * Duo's prompt module: the identity, guidance, and team context Duo owns.
 *
 * `teams/registry.ts` consumes this object and stays the only dispatch table.
 */

import { getDuoRoleGuidanceFromContext } from './fromContext';
import { DUO_ROLE_IDENTITY } from './role-identity';
import { getDuoTeamContext } from './team-context';
import type { TeamPromptModule } from '../../registry';

export const DUO_PROMPT_MODULE = {
  teamId: 'duo',
  roleIdentity: DUO_ROLE_IDENTITY,
  getRoleGuidance: getDuoRoleGuidanceFromContext,
  getTeamContext: getDuoTeamContext,
} satisfies TeamPromptModule<'duo'>;
