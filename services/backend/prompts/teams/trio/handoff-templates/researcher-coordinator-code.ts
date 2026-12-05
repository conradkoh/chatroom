/**
 * Key: `trio:researcher->coordinator`.
 * Trio researcher → coordinator handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getResearcherToEntryPointHandoffTemplate } from '../../researcher-handoff-templates';

export function getResearcherCoordinatorCodeTemplate(query: HandoffTemplateQuery): string {
  return getResearcherToEntryPointHandoffTemplate(query);
}
