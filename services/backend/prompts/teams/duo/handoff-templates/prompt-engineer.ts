import { getPromptEngineerPlannerCodeTemplate } from './prompt-engineer-planner-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const duoPromptEngineerHandoffContract = {
  role: 'prompt-engineer',
  receivesFrom: ['planner'],
  returnsTo: ['planner'],
  outboundTemplates: {
    planner: getPromptEngineerPlannerCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'duo', 'prompt-engineer'>;
