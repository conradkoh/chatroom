import { getProductManagerPlannerCodeTemplate } from './product-manager-planner-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const duoProductManagerHandoffContract = {
  role: 'product-manager',
  receivesFrom: ['planner'],
  returnsTo: ['planner'],
  outboundTemplates: {
    planner: getProductManagerPlannerCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'duo', 'product-manager'>;
