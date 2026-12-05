/**
 * Key: `solo:prompt-engineer->solo`.
 * Solo prompt-engineer → solo handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getPromptEngineerToEntryPointHandoffTemplate } from '../../prompt-engineer-handoff-templates';

export function getPromptEngineerSoloCodeTemplate(query: HandoffTemplateQuery): string {
  return getPromptEngineerToEntryPointHandoffTemplate(query);
}
