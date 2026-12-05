/**
 * Key: `trio:reviewer->coordinator`.
 * Trio reviewer → coordinator handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getReviewerToEntryPointHandoffTemplate } from '../../reviewer-handoff-templates';

export function getReviewerCoordinatorCodeTemplate(query: HandoffTemplateQuery): string {
  return getReviewerToEntryPointHandoffTemplate(query);
}
