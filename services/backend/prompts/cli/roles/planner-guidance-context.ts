import type { PlannerGuidanceParams } from '../../types/cli';
import { getCliInvocation } from '../command-surface';

export function getPlannerGuidanceContext(ctx: PlannerGuidanceParams) {
  const { convexUrl, teamRoles, chatroomId, role } = ctx;
  const cli = getCliInvocation({ surface: ctx.commandSurface, convexUrl });
  const members = teamRoles;

  return {
    ...ctx,
    cli,
    members,
    chatroomId,
    role,
  };
}
