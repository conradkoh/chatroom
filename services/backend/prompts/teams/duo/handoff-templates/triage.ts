import { getTriagePlannerCodeTemplate } from './triage-planner-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const duoTriageHandoffContract = {
  role: 'triage',
  receivesFrom: ['planner'],
  returnsTo: ['planner'],
  outboundTemplates: {
    planner: getTriagePlannerCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'duo', 'triage'>;
