import { getArchitectPlannerCodeTemplate } from './architect-planner-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const duoArchitectHandoffContract = {
  role: 'architect',
  receivesFrom: ['planner'],
  returnsTo: ['planner'],
  outboundTemplates: {
    planner: getArchitectPlannerCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'duo', 'architect'>;
