/**
 * Key: `solo:solo->uiux-engineer`.
 * Solo solo → uiux-engineer handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToUiuxEngineerHandoffTemplate } from '../../uiux-engineer-handoff-templates';

export function getSoloUiuxEngineerCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToUiuxEngineerHandoffTemplate(query);
}
