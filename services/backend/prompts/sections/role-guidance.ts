/**
 * Role Guidance Section
 *
 * Team-aware role guidance (workflow, handoffs, best practices).
 * Wraps getRoleGuidanceFromContext into a PromptSection.
 */

import { getRoleClassConstraintSection } from '../cli/sections';
import { buildSelectorContext, getRoleGuidanceFromContext } from '../selector-context';
import { getChatroomIdLine } from './chatroom-id-line';
import { WRITING_STANDARD } from './writing-standard';
import type { SelectorContext, PromptSection } from '../types/sections';
import { createSection } from '../types/sections';

/**
 * Generate the role guidance section using the SelectorContext dispatcher.
 *
 * This returns the shared writing standard, the chatroom id line, the full team-aware
 * role guidance (duo builder, duo planner, etc.) by delegating to
 * getRoleGuidanceFromContext which follows the team → base fallback pattern, then the
 * role's class rule from the shared class table. The writing standard comes first so
 * it precedes the operating model.
 */
export function getRoleGuidanceSection(ctx: SelectorContext): PromptSection {
  const guidance = getRoleGuidanceFromContext(ctx);
  const classConstraint = getRoleClassConstraintSection(ctx.role);
  const chatroomIdLine = getChatroomIdLine(ctx.chatroomId ?? '');
  const content = [WRITING_STANDARD, chatroomIdLine, guidance, classConstraint]
    .filter(Boolean)
    .join('\n\n');
  return createSection('role-guidance', 'knowledge', content);
}

/**
 * Re-export buildSelectorContext for convenience.
 */
export { buildSelectorContext, getRoleGuidanceFromContext };
