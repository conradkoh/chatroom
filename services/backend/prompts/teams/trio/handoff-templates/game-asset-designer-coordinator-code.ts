/**
 * Key: `trio:game-asset-designer->coordinator`.
 * Trio game asset designer → coordinator handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getGameAssetDesignerToEntryPointHandoffTemplate } from '../../game-asset-designer-handoff-templates';

export function getGameAssetDesignerCoordinatorCodeTemplate(query: HandoffTemplateQuery): string {
  return getGameAssetDesignerToEntryPointHandoffTemplate(query);
}
