import { getVerifierSoloCodeTemplate } from './verifier-solo-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const soloVerifierHandoffContract = {
  role: 'verifier',
  receivesFrom: ['solo'],
  returnsTo: ['solo'],
  outboundTemplates: {
    solo: getVerifierSoloCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'solo', 'verifier'>;
