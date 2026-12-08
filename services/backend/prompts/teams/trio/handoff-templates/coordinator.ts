/**
 * The trio coordinator owns all coordination; it never hands off to builder.
 *
 * The coordinator receives the user conversation and every returned brief, and
 * returns work to the user and to each specialist or the specifier. Each role pair uses one stable handoff template.
 */

import { getCoordinatorArchitectCodeTemplate } from './coordinator-architect-code';
import { getCoordinatorGameAssetDesignerCodeTemplate } from './coordinator-game-asset-designer-code';
import { getCoordinatorProductManagerCodeTemplate } from './coordinator-product-manager-code';
import { getCoordinatorPromptEngineerCodeTemplate } from './coordinator-prompt-engineer-code';
import { getCoordinatorResearcherCodeTemplate } from './coordinator-researcher-code';
import { getCoordinatorReviewerCodeTemplate } from './coordinator-reviewer-code';
import { getCoordinatorSpecifierCodeTemplate } from './coordinator-specifier-code';
import { getCoordinatorTriageCodeTemplate } from './coordinator-triage-code';
import { getCoordinatorUiuxEngineerCodeTemplate } from './coordinator-uiux-engineer-code';
import { getCoordinatorVerifierCodeTemplate } from './coordinator-verifier-code';
import { getUserReplyTemplate } from '../../../cli/handoff/user-reply-template';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const trioCoordinatorHandoffContract = {
  role: 'coordinator',
  receivesFrom: [
    'user',
    'specifier',
    'architect',
    'prompt-engineer',
    'product-manager',
    'uiux-engineer',
    'triage',
    'researcher',
    'reviewer',
    'game-asset-designer',
    'verifier',
  ],
  returnsTo: [
    'user',
    'specifier',
    'architect',
    'prompt-engineer',
    'product-manager',
    'uiux-engineer',
    'triage',
    'researcher',
    'reviewer',
    'game-asset-designer',
    'verifier',
  ],
  outboundTemplates: {
    user: getUserReplyTemplate,
    specifier: getCoordinatorSpecifierCodeTemplate,
    architect: getCoordinatorArchitectCodeTemplate,
    'prompt-engineer': getCoordinatorPromptEngineerCodeTemplate,
    'product-manager': getCoordinatorProductManagerCodeTemplate,
    'uiux-engineer': getCoordinatorUiuxEngineerCodeTemplate,
    triage: getCoordinatorTriageCodeTemplate,
    researcher: getCoordinatorResearcherCodeTemplate,
    reviewer: getCoordinatorReviewerCodeTemplate,
    'game-asset-designer': getCoordinatorGameAssetDesignerCodeTemplate,
    verifier: getCoordinatorVerifierCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio', 'coordinator'>;
