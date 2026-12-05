import { getTriageCoordinatorCodeTemplate } from './triage-coordinator-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const trioTriageHandoffContract = {
  role: 'triage',
  receivesFrom: ['coordinator'],
  returnsTo: ['coordinator'],
  outboundTemplates: {
    coordinator: getTriageCoordinatorCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio', 'triage'>;
