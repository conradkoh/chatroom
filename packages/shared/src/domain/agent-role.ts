import {
  AGENT_ROLE_CLASS_LABELS,
  AGENT_ROLE_CLASSES,
  UNCLASSIFIED_AGENT_ROLE_CLASS,
  UNCLASSIFIED_AGENT_ROLE_CLASS_LABEL,
  getAgentRoleClassPolicy,
  type AgentRoleClassPolicy,
  AgentRoleClass,
} from './agent-role-class';
import { TEAM_PRESET_IDS, type TeamPresetId } from './team-kind';

export enum AgentRoleLifecycleTag {
  Permanent = 'permanent',
  Ephemeral = 'ephemeral',
}

export const AGENT_ROLE_LIFECYCLE_TAGS = [
  AgentRoleLifecycleTag.Permanent,
  AgentRoleLifecycleTag.Ephemeral,
] as const;

export interface AgentRoleTeamMembership {
  readonly teamId: TeamPresetId;
  readonly order: number;
}

export interface AgentRoleMetadata {
  readonly roleClass: AgentRoleClass;
  readonly tags: readonly [AgentRoleLifecycleTag];
  readonly teams: readonly [AgentRoleTeamMembership, ...AgentRoleTeamMembership[]];
  /**
   * The single edit this role may perform beyond its class rule, rendered directly after the class
   * rule so the prohibition and its exception are one statement. Absent for every other role.
   */
  readonly fileEditException?: string;
}

/** The sole authored source for builtin role lifecycle and team membership. */
const roleMetadata = {
  planner: {
    roleClass: AgentRoleClass.Coordination,
    tags: [AgentRoleLifecycleTag.Permanent],
    teams: [{ teamId: 'duo', order: 10 }],
  },
  coordinator: {
    roleClass: AgentRoleClass.Coordination,
    tags: [AgentRoleLifecycleTag.Permanent],
    teams: [{ teamId: 'trio', order: 10 }],
  },
  builder: {
    roleClass: AgentRoleClass.Work,
    tags: [AgentRoleLifecycleTag.Permanent],
    teams: [
      { teamId: 'duo', order: 50 },
      { teamId: 'trio', order: 50 },
    ],
  },
  solo: {
    roleClass: AgentRoleClass.Work,
    tags: [AgentRoleLifecycleTag.Permanent],
    teams: [{ teamId: 'solo', order: 10 }],
  },
  architect: {
    roleClass: AgentRoleClass.Planning,
    tags: [AgentRoleLifecycleTag.Ephemeral],
    teams: [
      { teamId: 'duo', order: 20 },
      { teamId: 'solo', order: 20 },
      { teamId: 'trio', order: 20 },
    ],
  },
  'prompt-engineer': {
    roleClass: AgentRoleClass.Work,
    tags: [AgentRoleLifecycleTag.Ephemeral],
    teams: [
      { teamId: 'duo', order: 22 },
      { teamId: 'solo', order: 22 },
      { teamId: 'trio', order: 22 },
    ],
  },
  triage: {
    roleClass: AgentRoleClass.Exploration,
    fileEditException:
      'Exception: the single regression test your own guidance permits as evidence.',
    tags: [AgentRoleLifecycleTag.Ephemeral],
    teams: [
      { teamId: 'duo', order: 30 },
      { teamId: 'solo', order: 30 },
      { teamId: 'trio', order: 30 },
    ],
  },
  'uiux-engineer': {
    roleClass: AgentRoleClass.Planning,
    tags: [AgentRoleLifecycleTag.Ephemeral],
    teams: [
      { teamId: 'duo', order: 40 },
      { teamId: 'solo', order: 40 },
      { teamId: 'trio', order: 40 },
    ],
  },
  researcher: {
    roleClass: AgentRoleClass.Exploration,
    tags: [AgentRoleLifecycleTag.Ephemeral],
    teams: [
      { teamId: 'duo', order: 25 },
      { teamId: 'trio', order: 25 },
    ],
  },
  'product-manager': {
    roleClass: AgentRoleClass.Planning,
    tags: [AgentRoleLifecycleTag.Ephemeral],
    teams: [
      { teamId: 'duo', order: 15 },
      { teamId: 'solo', order: 15 },
      { teamId: 'trio', order: 15 },
    ],
  },
  verifier: {
    roleClass: AgentRoleClass.Review,
    tags: [AgentRoleLifecycleTag.Ephemeral],
    teams: [
      { teamId: 'duo', order: 45 },
      { teamId: 'solo', order: 45 },
      { teamId: 'trio', order: 45 },
    ],
  },
  reviewer: {
    roleClass: AgentRoleClass.Review,
    tags: [AgentRoleLifecycleTag.Ephemeral],
    teams: [
      { teamId: 'duo', order: 35 },
      { teamId: 'trio', order: 35 },
    ],
  },
  'game-asset-designer': {
    roleClass: AgentRoleClass.Work,
    tags: [AgentRoleLifecycleTag.Ephemeral],
    teams: [
      { teamId: 'duo', order: 42 },
      { teamId: 'trio', order: 42 },
    ],
  },
  specifier: {
    roleClass: AgentRoleClass.Coordination,
    tags: [AgentRoleLifecycleTag.Permanent],
    teams: [{ teamId: 'trio', order: 48 }],
  },
} as const satisfies Record<string, AgentRoleMetadata>;

export type BuiltinAgentRole = keyof typeof roleMetadata;
export type KnownAgentRole = BuiltinAgentRole;
export type AgentRoleDefinition<R extends string = string> = Readonly<{ role: R }> &
  AgentRoleMetadata;
export type BuiltinAgentRoleDefinitions = {
  readonly [R in BuiltinAgentRole]: Readonly<{ role: R }> & (typeof roleMetadata)[R];
};
export type BuiltinTeamRole<T extends TeamPresetId> = {
  [R in BuiltinAgentRole]: Extract<
    (typeof roleMetadata)[R]['teams'][number],
    { teamId: T }
  > extends never
    ? never
    : R;
}[BuiltinAgentRole];
export type PermanentBuiltinTeamRole<T extends TeamPresetId> = {
  [
    R in BuiltinTeamRole<T>
  ]: (typeof roleMetadata)[R]['tags'][0] extends AgentRoleLifecycleTag.Permanent ? R : never;
}[BuiltinTeamRole<T>];

// Object.fromEntries loses the key/value correlation retained by roleMetadata.
export const AGENT_ROLE_DEFINITIONS: BuiltinAgentRoleDefinitions = Object.fromEntries(
  Object.entries(roleMetadata).map(([role, metadata]) => [role, { role, ...metadata }])
) as BuiltinAgentRoleDefinitions;

/** Exact canonical-key guard; callers normalize separately when appropriate. */
export function isBuiltinAgentRole(role: string): role is BuiltinAgentRole {
  return Object.prototype.hasOwnProperty.call(roleMetadata, role);
}

/** Returns builtin roles for a team in their explicitly authored order. */
export function getBuiltinRolesForTeam<T extends TeamPresetId>(
  teamId: T
): readonly BuiltinTeamRole<T>[] {
  const memberships = Object.values(AGENT_ROLE_DEFINITIONS).flatMap((definition) => {
    const membership = definition.teams.find((entry) => entry.teamId === teamId);
    return membership ? [{ role: definition.role, order: membership.order }] : [];
  });
  const roles = memberships.sort((left, right) => left.order - right.order).map(({ role }) => role);

  // Filtering the declared membership list narrows to the team-specific key union.
  return roles as BuiltinTeamRole<T>[];
}

export function normalizeAgentRole(role: string): string {
  return role.trim().toLowerCase();
}

/** Exact legacy role name that is no longer available for new configuration. */
export function isRetiredAgentRole(role: string): boolean {
  return normalizeAgentRole(role) === 'enhancer';
}

function validateNormalizedRoleName(role: string): string {
  const normalizedRole = normalizeAgentRole(role);
  if (normalizedRole.length === 0 || role !== normalizedRole) {
    throw new Error(`Agent role "${role}" must have a normalized nonempty name`);
  }
  return normalizedRole;
}

function validateRoleNotReserved(role: string, normalizedRole: string): void {
  if (normalizedRole === 'user' || normalizedRole === 'enhancer') {
    throw new Error(`Agent role "${role}" is reserved or retired`);
  }
}

function registerUniqueRoleName(
  role: string,
  normalizedRole: string,
  roleNames: Set<string>
): void {
  if (roleNames.has(normalizedRole)) {
    throw new Error(`Agent role "${role}" duplicates normalized role "${normalizedRole}"`);
  }
  roleNames.add(normalizedRole);
}

function validateRoleName(role: string, roleNames: Set<string>): void {
  const normalizedRole = validateNormalizedRoleName(role);
  validateRoleNotReserved(role, normalizedRole);
  registerUniqueRoleName(role, normalizedRole, roleNames);
}

function validateRoleLifecycle(definition: AgentRoleDefinition): void {
  const { role } = definition;
  if (
    !Array.isArray(definition.tags) ||
    definition.tags.length !== 1 ||
    !AGENT_ROLE_LIFECYCLE_TAGS.includes(definition.tags[0])
  ) {
    throw new Error(`Agent role "${role}" must declare exactly one recognized lifecycle tag`);
  }
}

function validateKnownTeam(role: string, teamId: TeamPresetId): void {
  if (!TEAM_PRESET_IDS.some((knownTeamId) => knownTeamId === teamId)) {
    throw new Error(`Agent role "${role}" has unknown team "${String(teamId)}"`);
  }
}

function validateUniqueRoleMembership(
  role: string,
  teamId: TeamPresetId,
  membershipsForRole: Set<TeamPresetId>
): void {
  if (membershipsForRole.has(teamId)) {
    throw new Error(`Agent role "${role}" has duplicate membership in team "${teamId}"`);
  }
  membershipsForRole.add(teamId);
}

function validateMembershipOrder(role: string, teamId: TeamPresetId, order: number): void {
  if (!Number.isSafeInteger(order) || order < 0) {
    throw new Error(
      `Agent role "${role}" has invalid order "${String(order)}" for team "${teamId}"`
    );
  }
}

function registerUniqueTeamOrder(
  role: string,
  teamId: TeamPresetId,
  order: number,
  teamOrders: Map<TeamPresetId, Map<number, string>>
): void {
  const orders = teamOrders.get(teamId) ?? new Map<number, string>();
  const conflictingRole = orders.get(order);
  if (conflictingRole !== undefined) {
    throw new Error(
      `Agent role "${role}" order ${order} for team "${teamId}" conflicts with role "${conflictingRole}"`
    );
  }
  orders.set(order, role);
  teamOrders.set(teamId, orders);
}

function validateMembership(
  role: string,
  membership: AgentRoleTeamMembership,
  membershipsForRole: Set<TeamPresetId>,
  teamOrders: Map<TeamPresetId, Map<number, string>>
): void {
  const { teamId, order } = membership;
  validateKnownTeam(role, teamId);
  validateUniqueRoleMembership(role, teamId, membershipsForRole);
  validateMembershipOrder(role, teamId, order);
  registerUniqueTeamOrder(role, teamId, order, teamOrders);
}

function validateRoleMemberships(
  definition: AgentRoleDefinition,
  teamOrders: Map<TeamPresetId, Map<number, string>>
): void {
  const { role, teams } = definition;
  if (!Array.isArray(teams) || teams.length === 0) {
    throw new Error(`Agent role "${role}" must declare at least one team membership`);
  }

  const membershipsForRole = new Set<TeamPresetId>();
  for (const membership of teams) {
    validateMembership(role, membership, membershipsForRole, teamOrders);
  }
}

/** Validates the authored class against the class table. */
function validateRoleClass(definition: AgentRoleDefinition): void {
  if (!AGENT_ROLE_CLASSES.includes(definition.roleClass)) {
    throw new Error(
      `Agent role "${definition.role}" declares an unknown role class "${String(definition.roleClass)}"`
    );
  }
}

/** Validates runtime data at the authored metadata boundary. */
export function validateAgentRoleDefinitions(definitions: readonly AgentRoleDefinition[]): void {
  const roleNames = new Set<string>();
  const teamOrders = new Map<TeamPresetId, Map<number, string>>();
  for (const definition of definitions) {
    validateRoleName(definition.role, roleNames);
    validateRoleLifecycle(definition);
    validateRoleMemberships(definition, teamOrders);
  }
  // Second pass: a definition malformed in another field keeps its original message.
  for (const definition of definitions) {
    validateRoleClass(definition);
  }
}

validateAgentRoleDefinitions(Object.values(AGENT_ROLE_DEFINITIONS));

/** Known roles have one lifecycle tag; unknown roles default to permanent. */
export function getAgentRoleTags(role: string): readonly [AgentRoleLifecycleTag] {
  const normalized = normalizeAgentRole(role);
  return isBuiltinAgentRole(normalized)
    ? AGENT_ROLE_DEFINITIONS[normalized].tags
    : [AgentRoleLifecycleTag.Permanent];
}

export function hasAgentRoleTag(role: string, tag: AgentRoleLifecycleTag): boolean {
  return getAgentRoleTags(role).includes(tag);
}

export function getPermanentRoleNames(roles: readonly string[]): string[] {
  return roles.filter(
    (role) => !isRetiredAgentRole(role) && hasAgentRoleTag(role, AgentRoleLifecycleTag.Permanent)
  );
}

export function isEphemeralAgentRole(role: string): boolean {
  return hasAgentRoleTag(role, AgentRoleLifecycleTag.Ephemeral);
}

export function isPermanentAgentRole(role: string): boolean {
  return hasAgentRoleTag(role, AgentRoleLifecycleTag.Permanent);
}

/** Builtin role class; undefined for custom, retired and unknown roles. */
export function getAgentRoleClass(role: string): AgentRoleClass | undefined {
  const normalized = normalizeAgentRole(role);
  return isBuiltinAgentRole(normalized) ? AGENT_ROLE_DEFINITIONS[normalized].roleClass : undefined;
}

/** The policy for a role's class; undefined for an unclassified role. */
export function getAgentRoleClassPolicyForRole(role: string): AgentRoleClassPolicy | undefined {
  const roleClass = getAgentRoleClass(role);
  return roleClass === undefined ? undefined : getAgentRoleClassPolicy(roleClass);
}

/** The declared edit exception for a role; '' when the role declares none or is not builtin. */
export function getAgentRoleFileEditException(role: string): string {
  const normalized = normalizeAgentRole(role);
  if (!isBuiltinAgentRole(normalized)) return '';
  const definition: AgentRoleMetadata = AGENT_ROLE_DEFINITIONS[normalized];
  return definition.fileEditException ?? '';
}

export interface AgentRoleClassGroup {
  readonly class: AgentRoleClass | typeof UNCLASSIFIED_AGENT_ROLE_CLASS;
  readonly label: string;
  readonly roles: readonly string[];
}

function addClassMember(
  membersByClass: Map<string, string[]>,
  classKey: string,
  role: string
): void {
  const members = membersByClass.get(classKey) ?? [];
  members.push(role);
  membersByClass.set(classKey, members);
}

/** Buckets each distinct normalized role under its class key, keeping the first spelling. */
function collectClassMembers(roles: readonly string[]): Map<string, string[]> {
  const membersByClass = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const role of roles) {
    const normalized = normalizeAgentRole(role);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    addClassMember(
      membersByClass,
      getAgentRoleClass(normalized) ?? UNCLASSIFIED_AGENT_ROLE_CLASS,
      role
    );
  }
  return membersByClass;
}

/**
 * Groups roles by class in `AGENT_ROLE_CLASSES` order with `unclassified` last.
 * Only non-empty groups; input (team) order is preserved inside a group; each
 * normalized role appears once, and the first spelling seen is the one kept.
 */
export function groupAgentRolesByClass(roles: readonly string[]): readonly AgentRoleClassGroup[] {
  const membersByClass = collectClassMembers(roles);
  const groups: AgentRoleClassGroup[] = [];
  for (const roleClass of AGENT_ROLE_CLASSES) {
    const members = membersByClass.get(roleClass);
    if (members) {
      groups.push({ class: roleClass, label: AGENT_ROLE_CLASS_LABELS[roleClass], roles: members });
    }
  }
  const unclassified = membersByClass.get(UNCLASSIFIED_AGENT_ROLE_CLASS);
  if (unclassified) {
    groups.push({
      class: UNCLASSIFIED_AGENT_ROLE_CLASS,
      label: UNCLASSIFIED_AGENT_ROLE_CLASS_LABEL,
      roles: unclassified,
    });
  }
  return groups;
}
