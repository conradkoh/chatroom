/**
 * Key: `duo:planner->reviewer`.
 * Duo planner → reviewer handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToReviewerHandoffTemplate } from '../../reviewer-handoff-templates';

export function getPlannerReviewerCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToReviewerHandoffTemplate(query);
}
