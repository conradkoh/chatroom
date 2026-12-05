/**
 * Key: `trio:uiux-engineer->coordinator`.
 * Trio UI/UX engineer → coordinator handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getUiuxEngineerToEntryPointHandoffTemplate } from '../../uiux-engineer-handoff-templates';

export function getUiuxEngineerCoordinatorCodeTemplate(query: HandoffTemplateQuery): string {
  return getUiuxEngineerToEntryPointHandoffTemplate(query);
}
