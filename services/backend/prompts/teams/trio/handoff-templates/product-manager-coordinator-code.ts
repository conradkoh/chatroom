/**
 * Key: `trio:product-manager->coordinator`.
 * Trio product manager → coordinator handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getProductManagerToEntryPointHandoffTemplate } from '../../product-manager-handoff-templates';

export function getProductManagerCoordinatorCodeTemplate(query: HandoffTemplateQuery): string {
  return getProductManagerToEntryPointHandoffTemplate(query);
}
