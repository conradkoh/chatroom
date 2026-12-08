/**
 * Handoff rules section for the planner role.
 */

import { getInterRoleHandoffRule, getUserHandoffVisibilityNote } from './inter-role-handoff-rule';
import { getHandoffContinuityRule } from '../../native/session-continuity';
import type { EntryPointImplementation } from '../../types/cli';

function buildHandoffRuleLines(config: EntryPointImplementation, cli: string): string {
  const lines: string[] = [];
  if (config.hasBuilder) {
    const target = config.implementationRole;
    lines.push(
      `- **To delegate implementation** → Hand off to \`${target}\` with clear requirements`
    );
    lines.push(
      `- **For rework** → Hand off back to \`${target}\` with specific feedback on what needs to change`
    );
  } else {
    lines.push(
      '- **To implement** → Work on the chatroom task directly (you are acting as implementer)'
    );
    lines.push('- **For rework** → Revise your implementation directly and re-validate');
  }
  lines.push(getInterRoleHandoffRule(cli));
  lines.push(
    `- **When the work is complete and ready for the user** → Hand off to \`user\` with a concise reply\n  ⚠️ ${getUserHandoffVisibilityNote()}`
  );
  return lines.join('\n');
}

/**
 * Generate the Handoff Rules section.
 */
export function getHandoffRulesSection(
  config: EntryPointImplementation,
  cli: string,
  nativeIntegration?: boolean
): string {
  const continuityRule = getHandoffContinuityRule(nativeIntegration);
  const continuityBlock = continuityRule ? `${continuityRule}\n\n` : '';
  return `**Handoff Rules:**

${continuityBlock}${buildHandoffRuleLines(config, cli)}`;
}
