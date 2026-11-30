/**
 * Class sections for the agent sidebar. `groupAgentRolesByClass` owns the class order, the
 * labels, dedupe and the `unclassified` bucket; this module only adds the lifecycle split each
 * section renders (rows first, then that class's collapsed ephemeral members) and the per-class
 * preview cap.
 */
import { groupAgentRolesByClass, isEphemeralAgentRole } from '@workspace/shared/domain/agent-role';

import {
  deriveEphemeralAgentGroups,
  type EphemeralAgentGroups,
} from './ephemeralAgentGroupDerivation';
import type { AgentStatus } from '../../hooks/useAgentStatuses';

export interface AgentClassSection {
  /** Class key (`coordination`…, or `unclassified`); also the per-class expansion key. */
  key: string;
  /** `Coordination`, …, `Unclassified`, from the shared taxonomy. */
  label: string;
  /** Permanent roles rendered as rows, in team order, capped per class. */
  permanentRoles: readonly string[];
  /** Permanent roles the cap hides; summed into the single View More count. */
  hiddenPermanentCount: number;
  /** This class's ephemeral roles, split by the existing assigned-task rule. */
  ephemeral: EphemeralAgentGroups;
  /** Every ephemeral role in the class (members + assigned), for the disclosure title. */
  ephemeralTotal: number;
}

export function deriveAgentClassSections(args: {
  /** Renderable roles: permanent + ephemeral, already excluding `user` and retired roles. */
  roles: readonly string[];
  agentStatuses: readonly AgentStatus[];
  isLoadingStatuses: boolean;
  previewLimit: number;
}): readonly AgentClassSection[] {
  return groupAgentRolesByClass(args.roles).map((group) => {
    const permanentRoles = group.roles.filter((role) => !isEphemeralAgentRole(role));
    const ephemeralRoles = group.roles.filter((role) => isEphemeralAgentRole(role));
    return {
      key: group.class,
      label: group.label,
      permanentRoles: permanentRoles.slice(0, args.previewLimit),
      hiddenPermanentCount: Math.max(0, permanentRoles.length - args.previewLimit),
      ephemeral: deriveEphemeralAgentGroups(
        ephemeralRoles,
        args.agentStatuses,
        args.isLoadingStatuses
      ),
      ephemeralTotal: ephemeralRoles.length,
    };
  });
}
