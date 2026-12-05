/**
 * Key: `trio:coordinator->triage`.
 * Trio coordinator → triage handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToTriageHandoffTemplate } from '../../triage-handoff-templates';

export function getCoordinatorTriageCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToTriageHandoffTemplate(query);
}
