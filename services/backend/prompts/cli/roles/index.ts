/**
 * Role-specific guidance aggregator for agent initialization prompts.
 */

// The role-module imports mirror fromContext.ts by design; both dispatch tables stay local.
// fallow-ignore-next-line code-duplication
import { getArchitectGuidance } from './architect';
import { getBuilderGuidance } from './builder';
import { getGameAssetDesignerGuidance } from './game-asset-designer';
import { getPlannerGuidance } from './planner';
import { getProductManagerGuidance } from './product-manager';
import { getPromptEngineerGuidance } from './prompt-engineer';
import { getResearcherGuidance } from './researcher';
import { getReviewerGuidance } from './reviewer';
import { getTriageGuidance } from './triage';
import { getUiuxEngineerGuidance } from './uiux-engineer';
import { getVerifierGuidance } from './verifier';
import { getCliInvocation } from '../command-surface';

type RoleSpecificGuidanceParams = {
  role: string;
  teamRoles: string[];
  isEntryPoint: boolean;
  convexUrl: string;
  chatroomId?: string | undefined;
  nativeIntegration?: boolean | undefined;
  codeChangesTarget: string;
  questionTarget?: string | undefined;
  /** Role the specialist guidance hands off to (from the team contract). */
  recipientRole: string;
};

/** Example invocation for specialist placeholder commands: never carries the env prefix. */
const SPECIALIST_EXAMPLE_CLI = getCliInvocation(undefined);

const ROLE_GUIDANCE_BY_ROLE: Record<string, (params: RoleSpecificGuidanceParams) => string> = {
  planner: getPlannerGuidance,
  builder: getBuilderGuidance,
  architect: (params) =>
    getArchitectGuidance({
      recipientRole: params.recipientRole,
      nativeIntegration: params.nativeIntegration,
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  researcher: (params) =>
    getResearcherGuidance({
      recipientRole: params.recipientRole,
      nativeIntegration: params.nativeIntegration,
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  'prompt-engineer': (params) =>
    getPromptEngineerGuidance({
      recipientRole: params.recipientRole,
      nativeIntegration: params.nativeIntegration,
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  'product-manager': (params) =>
    getProductManagerGuidance({
      recipientRole: params.recipientRole,
      nativeIntegration: params.nativeIntegration,
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  reviewer: (params) =>
    getReviewerGuidance({
      recipientRole: params.recipientRole,
      nativeIntegration: params.nativeIntegration,
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  'game-asset-designer': (params) =>
    getGameAssetDesignerGuidance({
      recipientRole: params.recipientRole,
      nativeIntegration: params.nativeIntegration,
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  triage: (params) =>
    getTriageGuidance({
      recipientRole: params.recipientRole,
      nativeIntegration: params.nativeIntegration,
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  verifier: (params) =>
    getVerifierGuidance({
      recipientRole: params.recipientRole,
      nativeIntegration: params.nativeIntegration,
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  'uiux-engineer': (params) =>
    getUiuxEngineerGuidance({
      recipientRole: params.recipientRole,
      nativeIntegration: params.nativeIntegration,
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
};

/**
 * Generate role-specific guidance based on the role
 */
export function getRoleSpecificGuidance(
  role: string,
  teamRoles: string[],
  isEntryPoint: boolean,
  convexUrl: string,
  recipientRole: string
): string {
  const normalizedRole = role.toLowerCase();
  return (
    ROLE_GUIDANCE_BY_ROLE[normalizedRole]?.({
      role,
      teamRoles,
      isEntryPoint,
      convexUrl,
      recipientRole,
      // The contract recipient is also the builder's post-code-change target.
      codeChangesTarget: recipientRole,
    }) ?? ''
  );
}

// Re-export individual role functions for direct access
export { getBuilderGuidance, getPlannerGuidance };

// Re-export SelectorContext-based adapters (Phase 1.2)
export {
  getBaseRoleGuidanceFromContext,
  getBaseBuilderGuidanceFromContext,
  getBasePlannerGuidanceFromContext,
  toBuilderParams,
  toPlannerParams,
} from './fromContext';
