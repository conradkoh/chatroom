import { getPromptEngineerCoordinatorCodeTemplate } from './prompt-engineer-coordinator-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const trioPromptEngineerHandoffContract = {
  role: 'prompt-engineer',
  receivesFrom: ['coordinator'],
  returnsTo: ['coordinator'],
  outboundTemplates: {
    coordinator: getPromptEngineerCoordinatorCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio', 'prompt-engineer'>;
