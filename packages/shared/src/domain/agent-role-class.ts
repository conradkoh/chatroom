/**
 * Agent role classes — the authored permission taxonomy for the builtin agent roles.
 *
 * One class per builtin role, declared as `roleClass` in `agent-role.ts`. Only `work`
 * may edit repository files. This module is the only source of that rule, of the
 * sentence every role prompt renders, and of the class labels consumers display.
 *
 * Imports nothing: `agent-role.ts` owns the role -> class mapping, so the taxonomy
 * stays free of a module cycle.
 */

export enum AgentRoleClass {
  Coordination = 'coordination',
  Exploration = 'exploration',
  Planning = 'planning',
  Review = 'review',
  Work = 'work',
}

/**
 * Display order: who decides, what it designs, what it looks up, what it checks, what it changes.
 * `unclassified` is a UI-only group, never a class, and always sorts last.
 */
export const AGENT_ROLE_CLASSES = [
  AgentRoleClass.Coordination,
  AgentRoleClass.Planning,
  AgentRoleClass.Exploration,
  AgentRoleClass.Review,
  AgentRoleClass.Work,
] as const;

/** Group key for custom, retired and unknown roles; never a class. */
export const UNCLASSIFIED_AGENT_ROLE_CLASS = 'unclassified' as const;

/** Label for the unclassified group. */
export const UNCLASSIFIED_AGENT_ROLE_CLASS_LABEL = 'Unclassified';

/** The permission ceiling of one class. A role's own guidance may be stricter. */
export interface AgentRoleClassPolicy {
  /** The highest file-edit permission this class grants. */
  readonly fileEdits: 'allowed' | 'forbidden';
  /** Document kinds a role of this class may publish; `note` is open to every class. */
  readonly documentKinds: readonly string[];
  /** The one sentence every role of this class carries in its guidance. */
  readonly fileEditRule: string;
  /**
   * Rendered directly after `fileEditRule` for every role of this class. States that the rule is a
   * ceiling and names the tiebreaker, so a role whose own guidance is stricter is never left with two
   * flat contradictions. '' when the class rule needs no tiebreaker.
   */
  readonly fileEditCeilingNote: string;
}

export const AGENT_ROLE_CLASS_POLICIES: Record<AgentRoleClass, AgentRoleClassPolicy> = {
  [AgentRoleClass.Coordination]: {
    fileEdits: 'forbidden',
    documentKinds: ['note'],
    fileEditRule:
      'Role class: coordination. Editing repository files is forbidden for this role class.',
    fileEditCeilingNote: '',
  },
  [AgentRoleClass.Exploration]: {
    fileEdits: 'forbidden',
    documentKinds: ['research', 'note'],
    fileEditRule:
      'Role class: exploration. Editing repository files is forbidden for this role class.',
    fileEditCeilingNote: '',
  },
  [AgentRoleClass.Planning]: {
    fileEdits: 'forbidden',
    documentKinds: ['prd', 'design', 'ux-design', 'note'],
    fileEditRule:
      'Role class: planning. Editing repository files is forbidden for this role class.',
    fileEditCeilingNote: '',
  },
  [AgentRoleClass.Review]: {
    fileEdits: 'forbidden',
    documentKinds: ['review', 'note'],
    fileEditRule: 'Role class: review. Editing repository files is forbidden for this role class.',
    fileEditCeilingNote: '',
  },
  [AgentRoleClass.Work]: {
    fileEdits: 'allowed',
    documentKinds: ['design', 'note'],
    fileEditRule: 'Role class: work. Editing repository files is permitted for this role class.',
    fileEditCeilingNote: 'Your own role guidance may be stricter; where it is, follow it.',
  },
};

export const AGENT_ROLE_CLASS_LABELS: Record<AgentRoleClass, string> = {
  [AgentRoleClass.Coordination]: 'Coordination',
  [AgentRoleClass.Exploration]: 'Exploration',
  [AgentRoleClass.Planning]: 'Planning',
  [AgentRoleClass.Review]: 'Review',
  [AgentRoleClass.Work]: 'Work',
};

/** The policy for a class key. */
export function getAgentRoleClassPolicy(roleClass: AgentRoleClass): AgentRoleClassPolicy {
  return AGENT_ROLE_CLASS_POLICIES[roleClass];
}
