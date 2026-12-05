/**
 * Key: `duo:planner->game-asset-designer`.
 * Duo planner → game asset designer handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToGameAssetDesignerHandoffTemplate } from '../../game-asset-designer-handoff-templates';

export function getPlannerGameAssetDesignerCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToGameAssetDesignerHandoffTemplate(query);
}
