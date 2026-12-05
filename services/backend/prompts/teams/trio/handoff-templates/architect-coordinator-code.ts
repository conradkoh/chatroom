/**
 * Key: `trio:architect->coordinator`.
 * Trio architect → coordinator handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getArchitectToEntryPointHandoffTemplate } from '../../architect-handoff-templates';

export function getArchitectCoordinatorCodeTemplate(query: HandoffTemplateQuery): string {
  return getArchitectToEntryPointHandoffTemplate(query, { planPublishing: true });
}
