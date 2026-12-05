/**
 * Key: `trio:coordinator->reviewer`.
 * Trio coordinator → reviewer handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToReviewerHandoffTemplate } from '../../reviewer-handoff-templates';

export function getCoordinatorReviewerCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToReviewerHandoffTemplate(query);
}
