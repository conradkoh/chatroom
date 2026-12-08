/**
 * Duo planner role-owned handoff contract.
 *
 * The duo planner owns its outbound targets (builder, user). It receives work
 * from the user and the builder (handbacks). Each target selects its key file
 * through one stable template per target.
 */

import { getPlannerArchitectCodeTemplate } from './planner-architect-code';
import { getPlannerBuilderCodeTemplate } from './planner-builder-code';
import { getPlannerGameAssetDesignerCodeTemplate } from './planner-game-asset-designer-code';
import { getPlannerProductManagerCodeTemplate } from './planner-product-manager-code';
import { getPlannerPromptEngineerCodeTemplate } from './planner-prompt-engineer-code';
import { getPlannerResearcherCodeTemplate } from './planner-researcher-code';
import { getPlannerReviewerCodeTemplate } from './planner-reviewer-code';
import { getPlannerTriageCodeTemplate } from './planner-triage-code';
import { getPlannerUiuxEngineerCodeTemplate } from './planner-uiux-engineer-code';
import { getPlannerVerifierCodeTemplate } from './planner-verifier-code';
import { getUserReplyTemplate } from '../../../cli/handoff/user-reply-template';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const duoPlannerHandoffContract = {
  role: 'planner',
  receivesFrom: [
    'user',
    'builder',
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
    'builder',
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
    builder: getPlannerBuilderCodeTemplate,
    architect: getPlannerArchitectCodeTemplate,
    'prompt-engineer': getPlannerPromptEngineerCodeTemplate,
    'product-manager': getPlannerProductManagerCodeTemplate,
    'uiux-engineer': getPlannerUiuxEngineerCodeTemplate,
    triage: getPlannerTriageCodeTemplate,
    researcher: getPlannerResearcherCodeTemplate,
    reviewer: getPlannerReviewerCodeTemplate,
    'game-asset-designer': getPlannerGameAssetDesignerCodeTemplate,
    verifier: getPlannerVerifierCodeTemplate,
    user: getUserReplyTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'duo', 'planner'>;
