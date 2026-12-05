/**
 * Key: `duo:product-manager->planner`.
 * Duo product manager → planner handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getProductManagerToEntryPointHandoffTemplate } from '../../product-manager-handoff-templates';

export function getProductManagerPlannerCodeTemplate(query: HandoffTemplateQuery): string {
  return getProductManagerToEntryPointHandoffTemplate(query);
}
