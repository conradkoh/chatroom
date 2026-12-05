/**
 * Key: `duo:game-asset-designer->planner`.
 * Duo game asset designer → planner handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getGameAssetDesignerToEntryPointHandoffTemplate } from '../../game-asset-designer-handoff-templates';

export function getGameAssetDesignerPlannerCodeTemplate(query: HandoffTemplateQuery): string {
  return getGameAssetDesignerToEntryPointHandoffTemplate(query);
}
