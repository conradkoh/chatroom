import type { BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';
import { getArchitectToEntryPointHandoffTemplate } from '../../architect-handoff-templates';

export const trioV2ArchitectHandoffContract = {
  role: 'architect',
  receivesFrom: ['coordinator'],
  returnsTo: ['coordinator'],
  outboundTemplates: {
    coordinator: (query) =>
      getArchitectToEntryPointHandoffTemplate(query, { planPublishing: true }),
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio-v2', 'architect'>;
