/**
 * SelectorContext adapters for the Trio v2 role guidance.
 */
import { getTrioV2CoordinatorGuidance } from './coordinator';
import { getPrimeGuidance } from './prime';
import { getRefineGuidance } from './refine';
import type { PlannerGuidanceParams } from '../../../types/cli';
import type { SelectorContext } from '../../../types/sections';

function toTrioV2RoleParams(ctx: SelectorContext): PlannerGuidanceParams {
  return {
    role: ctx.role,
    teamRoles: ctx.teamRoles,
    isEntryPoint: ctx.isEntryPoint,
    convexUrl: ctx.convexUrl,
    chatroomId: ctx.chatroomId,
    nativeIntegration: ctx.nativeIntegration,
  };
}

/**
 * Dispatch coordinator, Prime, and Refine guidance. Return null for every
 * other role so specialists fall through to the base guidance.
 */
export function getTrioV2RoleGuidanceFromContext(ctx: SelectorContext): string | null {
  const normalizedRole = ctx.role.toLowerCase();

  if (normalizedRole === 'coordinator') {
    return getTrioV2CoordinatorGuidance(toTrioV2RoleParams(ctx));
  }
  if (normalizedRole === 'prime') {
    return getPrimeGuidance(toTrioV2RoleParams(ctx));
  }
  if (normalizedRole === 'refine') {
    return getRefineGuidance(toTrioV2RoleParams(ctx));
  }

  return null;
}
