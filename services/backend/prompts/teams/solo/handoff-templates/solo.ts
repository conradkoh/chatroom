/**
 * Solo role-owned handoff contract.
 *
 * The solo agent is the only team member: it receives work from and returns
 * work to the user. Each role pair uses one stable handoff template.
 */

import { getSoloArchitectCodeTemplate } from './solo-architect-code';
import { getSoloProductManagerCodeTemplate } from './solo-product-manager-code';
import { getSoloPromptEngineerCodeTemplate } from './solo-prompt-engineer-code';
import { getSoloTriageCodeTemplate } from './solo-triage-code';
import { getSoloUiuxEngineerCodeTemplate } from './solo-uiux-engineer-code';
import { getSoloVerifierCodeTemplate } from './solo-verifier-code';
import { getUserReplyTemplate } from '../../../cli/handoff/user-reply-template';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const soloHandoffContract = {
  role: 'solo',
  receivesFrom: [
    'user',
    'architect',
    'prompt-engineer',
    'product-manager',
    'uiux-engineer',
    'triage',
    'verifier',
  ],
  returnsTo: [
    'user',
    'architect',
    'prompt-engineer',
    'product-manager',
    'uiux-engineer',
    'triage',
    'verifier',
  ],
  outboundTemplates: {
    architect: getSoloArchitectCodeTemplate,
    'prompt-engineer': getSoloPromptEngineerCodeTemplate,
    'product-manager': getSoloProductManagerCodeTemplate,
    'uiux-engineer': getSoloUiuxEngineerCodeTemplate,
    triage: getSoloTriageCodeTemplate,
    verifier: getSoloVerifierCodeTemplate,
    user: getUserReplyTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'solo', 'solo'>;
