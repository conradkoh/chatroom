import type { BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';
import { getPromptEngineerToEntryPointHandoffTemplate } from '../../prompt-engineer-handoff-templates';

export const trioV2PromptEngineerHandoffContract = {
  role: 'prompt-engineer',
  receivesFrom: ['coordinator'],
  returnsTo: ['coordinator'],
  outboundTemplates: {
    coordinator: getPromptEngineerToEntryPointHandoffTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio-v2', 'prompt-engineer'>;
