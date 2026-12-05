/**
 * Key: `trio:coordinator->product-manager`.
 * Trio coordinator → product manager handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToProductManagerHandoffTemplate } from '../../product-manager-handoff-templates';

export function getCoordinatorProductManagerCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToProductManagerHandoffTemplate(query);
}
