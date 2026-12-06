/**
 * SelectorContext adapters for base role guidance functions.
 */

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
import { getSoloGuidanceFromContext } from '../../teams/solo/prompts/fromContext';
import type { BuilderGuidanceParams, PlannerGuidanceParams } from '../../types/cli';
import type { SelectorContext } from '../../types/sections';
import { getCliInvocation } from '../command-surface';
import { listHandoffTemplatePairs } from '../handoff-templates';

export function toBuilderParams(ctx: SelectorContext): BuilderGuidanceParams {
  return {
    role: ctx.role,
    teamRoles: ctx.teamRoles,
    isEntryPoint: ctx.isEntryPoint,
    convexUrl: ctx.convexUrl,
    nativeIntegration: ctx.nativeIntegration,
    // Contract recipient, e.g. `planner` for the duo builder.
    codeChangesTarget: resolveSpecialistRecipientRole(ctx),
  };
}

export function toPlannerParams(ctx: SelectorContext): PlannerGuidanceParams {
  return {
    role: ctx.role,
    teamRoles: ctx.teamRoles,
    isEntryPoint: ctx.isEntryPoint,
    convexUrl: ctx.convexUrl,
    chatroomId: ctx.chatroomId,
    nativeIntegration: ctx.nativeIntegration,
  };
}

export function getBaseBuilderGuidanceFromContext(ctx: SelectorContext): string {
  return getBuilderGuidance(toBuilderParams(ctx));
}

export function getBasePlannerGuidanceFromContext(ctx: SelectorContext): string {
  return getPlannerGuidance(toPlannerParams(ctx));
}

/**
 * Recipient a guidance hands off to, taken from the team's role-handoff
 * contract.
 *
 * For a builtin team (`duo`/`solo`) whose catalog declares a `returnsTo`
 * recipient for the role (the specialist roles and the duo builder), the
 * contract's return role wins; every such contract returns to exactly one role,
 * so the first pair is that recipient. When the role has no builtin contract
 * for the team — a custom team, an unknown team, or a builtin role with no
 * contract for that team such as solo `researcher` or solo `builder` — the
 * team's configured entry point is used; the empty string means neither exists.
 */
function resolveSpecialistRecipientRole(ctx: SelectorContext): string {
  const pairs = listHandoffTemplatePairs(ctx.team, ctx.role);
  if (pairs.length > 0) return pairs[0].toRole;
  return ctx.teamConfig?.entryPoint ?? '';
}

/** Example invocation for a specialist's placeholder commands: never carries the env prefix. */
const SPECIALIST_EXAMPLE_CLI = getCliInvocation(undefined);

/**
 * Base role guidance dispatch, keyed by lowercase role. Roles without base
 * guidance (or handled by team-specific dispatchers) resolve to undefined.
 */
const BASE_ROLE_GUIDANCE_BY_ROLE: Record<string, ((ctx: SelectorContext) => string) | undefined> = {
  planner: getBasePlannerGuidanceFromContext,
  builder: getBaseBuilderGuidanceFromContext,
  solo: getSoloGuidanceFromContext,
  architect: (ctx) =>
    getArchitectGuidance({
      nativeIntegration: ctx.nativeIntegration,
      recipientRole: resolveSpecialistRecipientRole(ctx),
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  researcher: (ctx) =>
    getResearcherGuidance({
      nativeIntegration: ctx.nativeIntegration,
      recipientRole: resolveSpecialistRecipientRole(ctx),
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  'prompt-engineer': (ctx) =>
    getPromptEngineerGuidance({
      nativeIntegration: ctx.nativeIntegration,
      recipientRole: resolveSpecialistRecipientRole(ctx),
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  'product-manager': (ctx) =>
    getProductManagerGuidance({
      nativeIntegration: ctx.nativeIntegration,
      recipientRole: resolveSpecialistRecipientRole(ctx),
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  reviewer: (ctx) =>
    getReviewerGuidance({
      nativeIntegration: ctx.nativeIntegration,
      recipientRole: resolveSpecialistRecipientRole(ctx),
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  'game-asset-designer': (ctx) =>
    getGameAssetDesignerGuidance({
      nativeIntegration: ctx.nativeIntegration,
      recipientRole: resolveSpecialistRecipientRole(ctx),
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  triage: (ctx) =>
    getTriageGuidance({
      nativeIntegration: ctx.nativeIntegration,
      recipientRole: resolveSpecialistRecipientRole(ctx),
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  verifier: (ctx) =>
    getVerifierGuidance({
      nativeIntegration: ctx.nativeIntegration,
      recipientRole: resolveSpecialistRecipientRole(ctx),
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
  'uiux-engineer': (ctx) =>
    getUiuxEngineerGuidance({
      nativeIntegration: ctx.nativeIntegration,
      recipientRole: resolveSpecialistRecipientRole(ctx),
      cli: SPECIALIST_EXAMPLE_CLI,
    }),
};

export function getBaseRoleGuidanceFromContext(ctx: SelectorContext): string {
  return BASE_ROLE_GUIDANCE_BY_ROLE[ctx.role.toLowerCase()]?.(ctx) ?? '';
}
