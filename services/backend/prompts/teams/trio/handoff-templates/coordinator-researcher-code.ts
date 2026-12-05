/**
 * Key: `trio:coordinator->researcher`.
 * Trio coordinator → researcher handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToResearcherHandoffTemplate } from '../../researcher-handoff-templates';

export function getCoordinatorResearcherCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToResearcherHandoffTemplate(query);
}
