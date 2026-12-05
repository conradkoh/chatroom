/**
 * Key: `duo:prompt-engineer->planner`.
 * Duo prompt-engineer → planner handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getPromptEngineerToEntryPointHandoffTemplate } from '../../prompt-engineer-handoff-templates';

export function getPromptEngineerPlannerCodeTemplate(query: HandoffTemplateQuery): string {
  return getPromptEngineerToEntryPointHandoffTemplate(query);
}
