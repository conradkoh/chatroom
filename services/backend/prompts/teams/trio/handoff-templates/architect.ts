import { getArchitectCoordinatorCodeTemplate } from './architect-coordinator-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const trioArchitectHandoffContract = {
  role: 'architect',
  receivesFrom: ['coordinator'],
  returnsTo: ['coordinator'],
  outboundTemplates: {
    coordinator: getArchitectCoordinatorCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio', 'architect'>;
