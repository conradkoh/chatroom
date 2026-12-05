import { getUiuxEngineerPlannerCodeTemplate } from './uiux-engineer-planner-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const duoUiuxEngineerHandoffContract = {
  role: 'uiux-engineer',
  receivesFrom: ['planner'],
  returnsTo: ['planner'],
  outboundTemplates: {
    planner: getUiuxEngineerPlannerCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'duo', 'uiux-engineer'>;
