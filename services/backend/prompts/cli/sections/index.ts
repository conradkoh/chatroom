/**
 * Barrel export for planner prompt section builders.
 *
 * Each section builder accepts an explicit team composition config
 * and returns a standalone prompt section string. Callers (team
 * prompt files) compose sections by passing their known team config —
 * no runtime derivation or conditionals inside the section builders.
 */

export { getCoreResponsibilitiesSection } from './core-responsibilities';
export { getHandoffTemplateDiscoveryGuidance } from './handoff-template-discovery';
export { getDelegationAndDecompositionSection } from './delegation-and-decomposition';
export { getDelegationGuidelinesSection, getSliceHeuristicsBlock } from './delegation-guidelines';
export { buildCmdHelper } from './delegation-guidelines';
export { getHandoffRulesSection } from './handoff-rules';
export { getInterRoleHandoffRule, getUserHandoffVisibilityNote } from './inter-role-handoff-rule';
export { getWhenWorkComesBackSection } from './when-work-comes-back';
export { getTeamCompositionSection, AGENT_PRESENCE_NOTE } from './team-composition';
export { getProofOfVerificationSection } from './proof-of-verification';
export { getRoleClassConstraintSection } from './role-class-constraint';
export {
  getOperatingModelSection,
  getPlannerPlusBuilderOperatingModel,
  getPlannerSoloOperatingModel,
} from './operating-model';
export type { TeamCompositionConfig } from './team-composition';
