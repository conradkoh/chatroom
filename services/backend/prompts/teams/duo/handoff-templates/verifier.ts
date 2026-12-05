import { getVerifierPlannerCodeTemplate } from './verifier-planner-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const duoVerifierHandoffContract = {
  role: 'verifier',
  receivesFrom: ['planner'],
  returnsTo: ['planner'],
  outboundTemplates: {
    planner: getVerifierPlannerCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'duo', 'verifier'>;
