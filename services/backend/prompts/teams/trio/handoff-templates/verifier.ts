import { getVerifierCoordinatorCodeTemplate } from './verifier-coordinator-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const trioVerifierHandoffContract = {
  role: 'verifier',
  receivesFrom: ['coordinator'],
  returnsTo: ['coordinator'],
  outboundTemplates: {
    coordinator: getVerifierCoordinatorCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio', 'verifier'>;
