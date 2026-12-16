/**
 * Key: `solo:solo->reviewer`.
 * Solo solo → reviewer handoff body. The solo agent implements its own change,
 * so the shared review trigger names no builder.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToReviewerHandoffTemplate } from '../../reviewer-handoff-templates';

export function getSoloReviewerCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToReviewerHandoffTemplate(query, { selfImplemented: true });
}
