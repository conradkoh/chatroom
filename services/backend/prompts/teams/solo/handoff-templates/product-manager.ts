import { getProductManagerSoloCodeTemplate } from './product-manager-solo-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const soloProductManagerHandoffContract = {
  role: 'product-manager',
  receivesFrom: ['solo'],
  returnsTo: ['solo'],
  outboundTemplates: {
    solo: getProductManagerSoloCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'solo', 'product-manager'>;
