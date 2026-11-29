/**
 * Common handoff template discovery guidance.
 *
 * Tells an agent to view the template for the exact sender → recipient pair
 * before work that may require a handoff. Static: no chatroom id and no
 * network calls.
 *
 * CLI-only: native harnesses inline the handoff templates on each task
 * delivery, so the discovery command is omitted there.
 */

import { getCliInvocation, type CommandSurface } from '../command-surface';
import { listHandoffTemplatePairs } from '../handoff-templates';
import { DEFAULT_HANDOFF_TEAM_ID, formatHandoffTemplateCommand } from '../handoff-templates/pair';

export interface HandoffTemplateDiscoveryGuidanceParams {
  teamId?: string | undefined;
  role: string;
  nativeIntegration?: boolean | undefined;
  /** Surface for the placeholder view-template examples, which never carry the env prefix. */
  commandSurface: CommandSurface;
}

export function getHandoffTemplateDiscoveryGuidance(
  params: HandoffTemplateDiscoveryGuidanceParams
): string {
  if (params.nativeIntegration) return '';

  const teamId = params.teamId ?? DEFAULT_HANDOFF_TEAM_ID;
  const cli = getCliInvocation({ surface: params.commandSurface, convexUrl: undefined });
  const pairs = listHandoffTemplatePairs(teamId, params.role);
  const commands = pairs.length
    ? pairs.map((pair) => formatHandoffTemplateCommand('view-template', pair, cli, '<chat|code>'))
    : [
        // Custom team/role: no catalog pairs, so show the placeholder command.
        formatHandoffTemplateCommand(
          'view-template',
          {
            teamId,
            fromRole: '<your-role>',
            toRole: '<recipient-role>',
          },
          cli,
          '<chat|code>'
        ),
      ];

  return `**Pair-keyed handoff templates:** Every handoff template is keyed by sender → recipient; a template written for one recipient must not be reused for another. Before work that may require a handoff, view the template for the exact pair you will send:
\`\`\`bash
${commands.join('\n')}
\`\`\`
All of --from, --to, and --mode are required; use the mode of your current task. This lists who you receive work from, who you return to, and every outbound handoff template you can use.`;
}
