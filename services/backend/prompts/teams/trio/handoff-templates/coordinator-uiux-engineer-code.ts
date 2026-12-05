/**
 * Key: `trio:coordinator->uiux-engineer`.
 * Trio coordinator → UI/UX engineer handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToUiuxEngineerHandoffTemplate } from '../../uiux-engineer-handoff-templates';

export function getCoordinatorUiuxEngineerCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToUiuxEngineerHandoffTemplate(query);
}
