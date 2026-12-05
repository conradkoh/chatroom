import { getUiuxEngineerCoordinatorCodeTemplate } from './uiux-engineer-coordinator-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const trioUiuxEngineerHandoffContract = {
  role: 'uiux-engineer',
  receivesFrom: ['coordinator'],
  returnsTo: ['coordinator'],
  outboundTemplates: {
    coordinator: getUiuxEngineerCoordinatorCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio', 'uiux-engineer'>;
