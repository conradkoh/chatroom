/**
 * Trio specifier role-owned handoff contract.
 *
 * The specifier receives work packages from the coordinator and handbacks from
 * the builder. It returns one package report to the coordinator (its upstream,
 * listed first) and work to the builder.
 */

import { getSpecifierBuilderCodeTemplate } from './specifier-builder-code';
import { getSpecifierCoordinatorCodeTemplate } from './specifier-coordinator-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const trioSpecifierHandoffContract = {
  role: 'specifier',
  receivesFrom: ['coordinator', 'builder'],
  returnsTo: ['coordinator', 'builder'],
  outboundTemplates: {
    coordinator: getSpecifierCoordinatorCodeTemplate,
    builder: getSpecifierBuilderCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio', 'specifier'>;
