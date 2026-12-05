/**
 * Key: `duo:planner->builder`.
 * Planner → builder delegation brief. Body only: the pair resolver prepends the
 * recipient callout and the title line. Fields that do not apply may be omitted.
 */

import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getBuilderDelegationBriefTemplate } from '../../builder-delegation-handoff-templates';

/** Getter for the duo `planner` → `builder` handoff. */
export function getPlannerBuilderCodeTemplate(query: HandoffTemplateQuery): string {
  return getBuilderDelegationBriefTemplate({
    delegatorRole: 'planner',
    gatesOwner: 'self',
    commandSurface: query.commandSurface,
  });
}
