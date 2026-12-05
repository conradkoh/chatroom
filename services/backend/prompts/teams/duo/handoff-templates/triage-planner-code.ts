/**
 * Key: `duo:triage->planner`.
 * Duo triage → planner handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getTriageToEntryPointHandoffTemplate } from '../../triage-handoff-templates';

export function getTriagePlannerCodeTemplate(query: HandoffTemplateQuery): string {
  return getTriageToEntryPointHandoffTemplate(query);
}
