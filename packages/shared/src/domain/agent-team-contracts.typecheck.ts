// fallow-ignore-file unused-file
import {
  AgentRoleLifecycleTag,
  AGENT_ROLE_DEFINITIONS,
  type AgentRoleMetadata,
  type BuiltinAgentRole,
  type BuiltinTeamRole,
  type PermanentBuiltinTeamRole,
} from './agent-role';
import { AgentRoleClass } from './agent-role-class';
import {
  getTeamStructure,
  TEAM_PRESETS,
  type BuiltinTeamPreset,
  type TeamStructure,
} from './team-presets';

// Each expected error exercises a production type constraint used by projections.
// @ts-expect-error Every builtin role must declare at least one team.
const missingTeams: AgentRoleMetadata = { tags: [AgentRoleLifecycleTag.Permanent] };
// @ts-expect-error Membership must be a nonempty tuple.
const emptyTeams: AgentRoleMetadata = { tags: [AgentRoleLifecycleTag.Permanent], teams: [] };
// @ts-expect-error A role class is required on every metadata entry.
const missingClass: AgentRoleMetadata = {
  tags: [AgentRoleLifecycleTag.Permanent],
  teams: [{ teamId: 'duo', order: 10 }],
};
const unknownClass: AgentRoleMetadata = {
  // @ts-expect-error A role class comes from the shared class enum.
  roleClass: 'orchestrator',
  tags: [AgentRoleLifecycleTag.Permanent],
  teams: [{ teamId: 'duo', order: 10 }],
};
const twoLifecycles: AgentRoleMetadata = {
  roleClass: AgentRoleClass.Coordination,
  // @ts-expect-error Builtin role metadata declares exactly one lifecycle.
  tags: [AgentRoleLifecycleTag.Permanent, AgentRoleLifecycleTag.Ephemeral],
  teams: [{ teamId: 'duo', order: 10 }],
};
const invalidTeam: AgentRoleMetadata = {
  roleClass: AgentRoleClass.Coordination,
  tags: [AgentRoleLifecycleTag.Permanent],
  // @ts-expect-error Membership team IDs come from the shared team-kind tuple.
  teams: [{ teamId: 'other', order: 10 }],
};
const mismatchedIdentity: typeof AGENT_ROLE_DEFINITIONS.planner = {
  ...AGENT_ROLE_DEFINITIONS.planner,
  // @ts-expect-error A definition's role identity must match its metadata key.
  role: 'triage',
};
// @ts-expect-error Builtin role names derive from metadata keys.
const customBuiltin: BuiltinAgentRole = 'designer';
// @ts-expect-error The solo-only role is not a Duo builtin member.
const duoSoloRole: BuiltinTeamRole<'duo'> = 'solo';

const duoPreset: BuiltinTeamPreset<'duo'> = { ...TEAM_PRESETS.duo };
// @ts-expect-error An ephemeral role cannot be a builtin team entry point.
const ephemeralEntry: BuiltinTeamPreset<'duo'> = { ...duoPreset, entryPoint: 'architect' };
const soloPreset: BuiltinTeamPreset<'solo'> = { ...TEAM_PRESETS.solo };
// @ts-expect-error Entry points must belong to their preset's team.
const outOfTeamEntry: BuiltinTeamPreset<'solo'> = { ...soloPreset, entryPoint: 'planner' };

const trioPreset: BuiltinTeamPreset<'trio'> = { ...TEAM_PRESETS.trio };
const trioSessionRule: BuiltinTeamPreset<'trio'> = {
  ...TEAM_PRESETS.trio,
  // @ts-expect-error session rules may only name team members
  handoffSessionRules: [{ from: 'planner', to: 'builder', sessionPolicy: 'new' }],
};
// @ts-expect-error planner is not a Trio builtin member.
const trioPlanner: BuiltinTeamRole<'trio'> = 'planner';
// @ts-expect-error specifier is not a Duo builtin member.
const duoSpecifier: BuiltinTeamRole<'duo'> = 'specifier';
// @ts-expect-error prime belongs to trio-v2, not trio
const trioPrime: BuiltinTeamRole<'trio'> = 'prime';
// @ts-expect-error specifier was replaced by prime in trio-v2
const trioV2Specifier: BuiltinTeamRole<'trio-v2'> = 'specifier';
// @ts-expect-error builder was replaced by refine in trio-v2
const trioV2Builder: BuiltinTeamRole<'trio-v2'> = 'builder';
const primeRole: BuiltinTeamRole<'trio-v2'> = 'prime';
const refinePermanent: PermanentBuiltinTeamRole<'trio-v2'> = 'refine';

const customStructure: TeamStructure = {
  teamId: 'custom',
  teamStructureId: 'custom',
  teamName: 'Custom',
  entryPoint: 'designer',
  roles: [{ role: 'designer', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false }],
};
const customResolvedStructure = getTeamStructure({
  teamId: 'custom',
  persistedRoles: ['designer'],
  persistedEntryPoint: 'designer',
});

void [
  missingTeams,
  emptyTeams,
  missingClass,
  unknownClass,
  twoLifecycles,
  invalidTeam,
  mismatchedIdentity,
  customBuiltin,
  duoSoloRole,
  ephemeralEntry,
  outOfTeamEntry,
  trioPreset,
  trioSessionRule,
  trioPlanner,
  duoSpecifier,
  trioPrime,
  trioV2Specifier,
  trioV2Builder,
  primeRole,
  refinePermanent,
  customStructure,
  customResolvedStructure,
];
