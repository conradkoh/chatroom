/**
 * Key: `solo:solo->prompt-engineer`.
 * Solo solo → prompt-engineer handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToPromptEngineerHandoffTemplate } from '../../prompt-engineer-handoff-templates';

export function getSoloPromptEngineerCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToPromptEngineerHandoffTemplate(query);
}
