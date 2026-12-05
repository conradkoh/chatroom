import { getPromptEngineerSoloCodeTemplate } from './prompt-engineer-solo-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const soloPromptEngineerHandoffContract = {
  role: 'prompt-engineer',
  receivesFrom: ['solo'],
  returnsTo: ['solo'],
  outboundTemplates: {
    solo: getPromptEngineerSoloCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'solo', 'prompt-engineer'>;
