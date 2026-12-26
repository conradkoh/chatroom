import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../api.js';
import type { CommandInboundEvent } from '../../domain/entities/claimed-machine-command.js';
import type { InboundSourceDeps, InboundSourceHandle } from '../contract.js';

/** Signal emitted when a command run row needs a start or a stop. */
export type CommandRunUpdatedSignal = Extract<CommandInboundEvent, { type: 'command-run.updated' }>;

interface CommandRunRow {
  _id: string | { toString(): string };
}

interface ActionableCommandRuns {
  pendingRuns?: CommandRunRow[] | undefined;
  stopRequestedRuns?: CommandRunRow[] | undefined;
}

function runId(run: CommandRunRow): string {
  return typeof run._id === 'string' ? run._id : run._id.toString();
}

export function startCommandRunSubscriber(
  deps: InboundSourceDeps,
  onSignal: (signal: CommandRunUpdatedSignal) => void
): InboundSourceHandle {
  // A run has separate notification identities for its start and stop actions.
  const seenPending = new Set<string>();
  const seenStop = new Set<string>();
  const sessionId = deps.sessionId as SessionId;

  // fallow-ignore-next-line complexity
  const emitRuns = (runs: CommandRunRow[] | undefined, seen: Set<string>): void => {
    if (!runs?.length) return;
    for (const run of runs) {
      const id = runId(run);
      if (seen.has(id)) continue;
      seen.add(id);
      onSignal({ type: 'command-run.updated', runId: id });
    }
  };

  const unsub = deps.wsClient.onUpdate(
    api.daemon.commands.listActionableCommandRuns,
    { sessionId, machineId: deps.machineId },
    (result: ActionableCommandRuns | null | undefined) => {
      if (!result) return;
      emitRuns(result.pendingRuns, seenPending);
      emitRuns(result.stopRequestedRuns, seenStop);
    },
    (err: unknown) => {
      console.warn(
        `[inbound:command-run] subscription error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  );

  return {
    async stop() {
      unsub();
    },
  };
}
