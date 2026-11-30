import {
  getAgentRoleClassPolicyForRole,
  getAgentRoleFileEditException,
} from '@workspace/shared/domain/agent-role';

/**
 * The class rule every builtin role carries in its guidance, plus the tiebreaker that makes it
 * self-resolving.
 *
 * The composer appends this as the last line of the guidance, so the class rule alone would be the
 * agent's final instruction: a role whose own guidance is stricter would end on a permission that
 * contradicts it, and a declared exception would render before the prohibition it qualifies. Each
 * class sentence therefore composes `fileEditRule` + the class's `fileEditCeilingNote` + the role's
 * `fileEditException`. `fileEditRule` stays a verbatim prefix so `agent-role-classes.test.ts` can
 * count it.
 *
 * Returns '' for unclassified roles (custom, retired, unknown), so their prompts
 * render no class rule and stay byte-identical.
 */
export function getRoleClassConstraintSection(role: string): string {
  const policy = getAgentRoleClassPolicyForRole(role);
  if (!policy) return '';
  const sentences = [
    policy.fileEditRule,
    policy.fileEditCeilingNote,
    getAgentRoleFileEditException(role),
  ].filter((sentence) => sentence !== '');
  return `**Role class constraint:** ${sentences.join(' ')}`;
}
