/**
 * Key: `solo:triage->solo`.
 * Solo triage → solo handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getTriageToEntryPointHandoffTemplate } from '../../triage-handoff-templates';

export function getTriageSoloCodeTemplate(query: HandoffTemplateQuery): string {
  return getTriageToEntryPointHandoffTemplate(query);
}
