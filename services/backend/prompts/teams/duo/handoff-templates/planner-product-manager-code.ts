/**
 * Key: `duo:planner->product-manager`.
 * Duo planner → product manager handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToProductManagerHandoffTemplate } from '../../product-manager-handoff-templates';

export function getPlannerProductManagerCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToProductManagerHandoffTemplate(query);
}
