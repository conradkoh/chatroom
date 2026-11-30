/**
 * Role Guidance Section
 *
 * Team-aware role guidance (workflow, handoffs, best practices).
 * Wraps getRoleGuidanceFromContext into a PromptSection.
 */

import { getRoleClassConstraintSection } from '../cli/sections';
import { buildSelectorContext, getRoleGuidanceFromContext } from '../selector-context';
import type { SelectorContext, PromptSection } from '../types/sections';
import { createSection } from '../types/sections';

/**
 * Generate the role guidance section using the SelectorContext dispatcher.
 *
 * This returns the full team-aware role guidance (duo builder, duo planner, etc.)
 * by delegating to getRoleGuidanceFromContext which follows the team → base fallback
 * pattern, followed by the role's class rule from the shared class table.
 */
export function getRoleGuidanceSection(ctx: SelectorContext): PromptSection {
  const guidance = getRoleGuidanceFromContext(ctx);
  const classConstraint = getRoleClassConstraintSection(ctx.role);
  const content = classConstraint ? `${guidance}\n\n${classConstraint}` : guidance;
  return createSection('role-guidance', 'knowledge', content);
}

/**
 * Re-export buildSelectorContext for convenience.
 */
export { buildSelectorContext, getRoleGuidanceFromContext };
