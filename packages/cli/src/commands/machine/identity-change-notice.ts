/**
 * Shared notice for a local machine identity change.
 *
 * The daemon rotation path and `chatroom machine reset` must state the same
 * consequence: old machine-scoped state stays on disk, and chatroom bindings
 * stay on the old identity until the user rebinds them.
 */

/** Describe the machine-scoped state that the old identity stops using. */
export function formatAbandonedIdentityLines(machineId: string): string[] {
  return [
    `The local state for machine identity ${machineId} is no longer used. The files stay on disk:`,
    `  • ~/.chatroom/machines/state/${machineId}.json (daemon agent state and event cursor)`,
    `  • ~/.chatroom/sync-state/${machineId}/ (workspace sync state)`,
    `  • ~/.chatroom/daemon/${machineId}/ (task handoff database)`,
    'Chatrooms bound to this machine identity must be rebound to the new one.',
  ];
}

/** Describe an automatic identity rotation, its reason, and its consequence. */
export function formatIdentityRotationNotice(args: {
  convexUrl: string;
  previousMachineId: string;
  nextMachineId: string;
  reason: string;
}): string[] {
  return [
    `The machine identity for ${args.convexUrl} changed from ${args.previousMachineId} to ${args.nextMachineId}.`,
    `Reason: ${args.reason}`,
    ...formatAbandonedIdentityLines(args.previousMachineId),
  ];
}
