import { getAgentRoleClassPolicyForRole } from '@workspace/shared/domain/agent-role';

/**
 * The class rule every builtin role carries in its guidance.
 *
 * Returns '' for unclassified roles (custom, retired, unknown), so their prompts
 * render no class rule and stay byte-identical.
 */
export function getRoleClassConstraintSection(role: string): string {
  const policy = getAgentRoleClassPolicyForRole(role);
  if (!policy) return '';
  return `**Role class constraint:** ${policy.fileEditRule}`;
}
