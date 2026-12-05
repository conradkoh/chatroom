/**
 * Key: `duo:reviewer->planner`.
 * Duo reviewer → planner handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getReviewerToEntryPointHandoffTemplate } from '../../reviewer-handoff-templates';

export function getReviewerPlannerCodeTemplate(query: HandoffTemplateQuery): string {
  return getReviewerToEntryPointHandoffTemplate(query);
}
