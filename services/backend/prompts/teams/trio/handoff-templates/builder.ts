/**
 * Trio builder role-owned handoff contract.
 *
 * The trio builder receives briefs from the specifier and returns work to the
 * specifier only.
 */

import { getBuilderSpecifierCodeTemplate } from './builder-specifier-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const trioBuilderHandoffContract = {
  role: 'builder',
  receivesFrom: ['specifier'],
  returnsTo: ['specifier'],
  outboundTemplates: {
    specifier: getBuilderSpecifierCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio', 'builder'>;
