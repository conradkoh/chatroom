import { getGameAssetDesignerCoordinatorCodeTemplate } from './game-asset-designer-coordinator-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const trioGameAssetDesignerHandoffContract = {
  role: 'game-asset-designer',
  receivesFrom: ['coordinator'],
  returnsTo: ['coordinator'],
  outboundTemplates: {
    coordinator: getGameAssetDesignerCoordinatorCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio', 'game-asset-designer'>;
