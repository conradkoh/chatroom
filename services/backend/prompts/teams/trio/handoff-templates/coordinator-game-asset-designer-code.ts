/**
 * Key: `trio:coordinator->game-asset-designer`.
 * Trio coordinator → game asset designer handoff body. Delegates to the shared body getter.
 */
import type { HandoffTemplateQuery } from '../../../cli/handoff-templates/contracts';
import { getEntryPointToGameAssetDesignerHandoffTemplate } from '../../game-asset-designer-handoff-templates';

export function getCoordinatorGameAssetDesignerCodeTemplate(query: HandoffTemplateQuery): string {
  return getEntryPointToGameAssetDesignerHandoffTemplate(query);
}
