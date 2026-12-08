/**
 * Trio v2 Refine handoff contract.
 *
 * The return to the coordinator is free-form. The getter returns null so the
 * delivery prompt prints no template block and no template instruction.
 */
import type { BuiltinTeamRoleHandoffContract } from '../../../cli/handoff-templates/contracts';

export const trioV2RefineHandoffContract = {
  role: 'refine',
  receivesFrom: ['coordinator', 'prime'],
  returnsTo: ['coordinator'],
  outboundTemplates: {
    coordinator: () => null,
  },
} as const satisfies BuiltinTeamRoleHandoffContract<'trio-v2', 'refine'>;
