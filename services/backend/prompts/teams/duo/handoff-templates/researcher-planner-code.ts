/**
 * Key: `duo:researcher->planner`.
 * Duo researcher → planner handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getResearcherToEntryPointHandoffTemplate } from '../../researcher-handoff-templates';

export function getResearcherPlannerCodeTemplate(query: HandoffTemplateQuery): string {
  return getResearcherToEntryPointHandoffTemplate(query);
}
