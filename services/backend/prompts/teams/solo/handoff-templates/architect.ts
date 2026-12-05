import { getArchitectSoloCodeTemplate } from './architect-solo-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const soloArchitectHandoffContract = {
  role: 'architect',
  receivesFrom: ['solo'],
  returnsTo: ['solo'],
  outboundTemplates: {
    solo: getArchitectSoloCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'solo', 'architect'>;
