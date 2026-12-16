/**
 * Key: `solo:reviewer->solo`.
 * Solo reviewer → solo handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getReviewerToEntryPointHandoffTemplate } from '../../reviewer-handoff-templates';

export function getReviewerSoloCodeTemplate(query: HandoffTemplateQuery): string {
  return getReviewerToEntryPointHandoffTemplate(query);
}
