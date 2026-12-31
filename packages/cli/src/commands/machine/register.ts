/**
 * Commander registration for the `chatroom machine` group.
 *
 * `src/index.ts` parses argv at import time, so this module exports the
 * registration function instead of registering as a side effect. Tests build a
 * program, register these commands, and inspect the command tree.
 */

import type { Command } from 'commander';

export function registerMachineCommands(parent: Command): void {
  const daemon = parent.command('daemon').description('Manage the machine daemon');

  daemon
    .command('start')
    .description('Start the machine daemon to listen for remote commands')
    .requiredOption(
      '--owner-user-id <userId>',
      'Backend user ID that must own the stored credential'
    )
    .action(async (options: { ownerUserId: string }) => {
      // NOTE: do NOT call maybeRequireAuth() here.
      // initDaemon() inside daemonStart() already handles local auth validation
      // (validateAuthentication) and the init retry loop handles backend connectivity.
      // Pre-flight requireAuth() makes a network call and exits on failure, which
      // causes pm2 to restart the daemon in a tight loop when the backend is down.
      const { daemonStart } = await import('./index.js');
      await daemonStart({ ownerUserId: options.ownerUserId });
    });

  daemon
    .command('stop')
    .description('Stop the running machine daemon')
    .action(async () => {
      const { daemonStop } = await import('./index.js');
      await daemonStop();
    });

  daemon
    .command('status')
    .description('Check if the machine daemon is running')
    .action(async () => {
      const { daemonStatus } = await import('./index.js');
      await daemonStatus();
    });

  const harness = parent.command('harness').description('Manage agent harnesses');

  harness
    .command('status')
    .description('List all registered harnesses and their detection status on this machine')
    .action(async () => {
      const { harnessStatus } = await import('./index.js');
      await harnessStatus();
    });

  parent
    .command('reset')
    .description('Reset the local machine identity for the current deployment')
    .option('-y, --yes', 'Reset without a confirmation prompt')
    .action(async (options: { yes?: boolean }) => {
      const { machineReset } = await import('./index.js');
      await machineReset(options);
    });
}
