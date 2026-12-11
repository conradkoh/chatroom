/**
 * `chatroom machine reset` — replace the local machine identity for the
 * current deployment only.
 *
 * The command makes no backend call, deletes no local state, and writes only
 * after a confirmation (or `--yes`). It shares the rotation helper with the
 * daemon recovery path, so both paths produce the same identity and notice.
 */

import { formatAbandonedIdentityLines } from './identity-change-notice.js';
import { isDaemonRunning } from './pid.js';
import { getConvexUrl } from '../../infrastructure/convex/client.js';
import {
  loadMachineConfig,
  rotateMachineIdentity,
  type RotatedMachineIdentity,
} from '../../infrastructure/machine/index.js';
import type { MachineConfig } from '../../infrastructure/machine/types.js';
import {
  MACHINE_DAEMON_START_COMMAND,
  MACHINE_RESET_COMMAND,
} from '../../utils/cli-command-formatting.js';
import { getErrorMessage } from '../../utils/convex-error.js';
import { createTerminalPrompt } from '../chatroom-transfer/transfer-prompt.js';

/** Local confirmation port, so tests do not stty the real terminal. */
export interface MachineResetPrompt {
  isInteractive: () => boolean;
  ask: (question: string) => Promise<string>;
}

/** All external effects of the reset command. */
export interface MachineResetDeps {
  convexUrl: string;
  loadMachineConfig: () => Promise<MachineConfig | null>;
  rotateMachineIdentity: () => Promise<RotatedMachineIdentity>;
  isDaemonRunning: () => { running: boolean; pid: number | null };
  prompt: MachineResetPrompt;
  out: (line: string) => void;
  err: (line: string) => void;
  exit: (code: number) => void;
}

export type MachineResetOptions = { yes?: boolean | undefined };

// fallow-ignore-next-line complexity
export async function machineReset(
  options: MachineResetOptions = {},
  deps?: MachineResetDeps
): Promise<void> {
  const d = deps ?? createMachineResetDeps();
  const current = await d.loadMachineConfig();
  if (!current) {
    d.out(`⚪ No machine identity for ${d.convexUrl}.`);
    d.out(`Run "${MACHINE_DAEMON_START_COMMAND}" to create one.`);
    return;
  }

  d.out(`🖥️  Machine: ${current.hostname}`);
  d.out(`   ID: ${current.machineId}`);
  d.out(`   Deployment: ${d.convexUrl}`);
  if (d.isDaemonRunning().running) {
    d.out(
      '⚠️  The daemon is running. Restart it after the reset so it registers the new identity.'
    );
  }
  for (const line of formatAbandonedIdentityLines(current.machineId)) d.out(line);

  if (options.yes !== true) {
    if (!d.prompt.isInteractive()) {
      d.err('❌ Machine reset requires confirmation.');
      d.err(`Run "${MACHINE_RESET_COMMAND} --yes" to confirm.`);
      d.exit(1);
      return;
    }
    const answer = await d.prompt.ask(`Reset the machine identity for ${d.convexUrl}? [y/N] `);
    if (!/^y(es)?$/i.test(answer.trim())) {
      d.out('⚪ Machine identity unchanged.');
      return;
    }
  }

  try {
    const { next } = await d.rotateMachineIdentity();
    d.out(`✅ New machine identity: ${next.machineId}`);
    d.out(`Run "${MACHINE_DAEMON_START_COMMAND}" to register it.`);
  } catch (error) {
    d.err(`❌ Could not reset the machine identity: ${getErrorMessage(error)}`);
    d.exit(1);
  }
}

function createMachineResetDeps(): MachineResetDeps {
  return {
    convexUrl: getConvexUrl(),
    loadMachineConfig,
    rotateMachineIdentity,
    isDaemonRunning,
    prompt: createTerminalPrompt(),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    exit: (code) => process.exit(code),
  };
}
