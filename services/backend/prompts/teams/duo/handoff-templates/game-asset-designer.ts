import { getGameAssetDesignerPlannerCodeTemplate } from './game-asset-designer-planner-code';
import { type BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const duoGameAssetDesignerHandoffContract = {
  role: 'game-asset-designer',
  receivesFrom: ['planner'],
  returnsTo: ['planner'],
  outboundTemplates: {
    planner: getGameAssetDesignerPlannerCodeTemplate,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'duo', 'game-asset-designer'>;
