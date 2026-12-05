import { getUiuxEngineerSoloCodeTemplate } from './uiux-engineer-solo-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const soloUiuxEngineerHandoffContract = {
  role: 'uiux-engineer',
  receivesFrom: ['solo'],
  returnsTo: ['solo'],
  outboundTemplates: {
    solo: getUiuxEngineerSoloCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'solo', 'uiux-engineer'>;
