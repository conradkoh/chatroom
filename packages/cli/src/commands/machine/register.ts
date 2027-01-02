/**
 * Commander registration for the `chatroom machine` group.
 *
 * `src/index.ts` parses argv at import time, so this module exports the
 * registration function instead of registering as a side effect. Tests build a
 * program, register these commands, and inspect the command tree.
 */

import type { Command } from 'commander';

import { getErrorMessage } from '../../utils/convex-error.js';

type CommandOutcome = { exitCode: number } | void;

async function runCommand(run: () => Promise<CommandOutcome>): Promise<void> {
  try {
    const outcome = await run();
    if (outcome !== undefined && outcome.exitCode !== 0) {
      process.exitCode = outcome.exitCode;
    }
  } catch (error) {
    console.error(getErrorMessage(error));
    process.exitCode = 1;
  }
}

const OWNER_USER_ID_OPTION =
  'Backend user ID that must own the stored credential (optional; when omitted, startup prints the backend-recorded credential owner)';
const DAEMON_URL_OPTION = 'Daemon local web UI URL (defaults to the local daemon port)';
const FORMAT_OPTION = 'Output format: text or json';

type DaemonActionOptions = {
  ownerUserId?: string | undefined;
  daemonUrl?: string | undefined;
  format?: string | undefined;
};

function daemonActionOptions(command: Command, description: string): Command {
  return command
    .description(description)
    .option('--owner-user-id <userId>', OWNER_USER_ID_OPTION)
    .option('--daemon-url <url>', DAEMON_URL_OPTION)
    .option('--format <format>', FORMAT_OPTION, 'text');
}

// fallow-ignore-next-line complexity
export function registerMachineCommands(parent: Command): void {
  const daemon = parent.command('daemon').description('Manage the machine daemon');

  daemon
    .command('start')
    .description('Start the machine daemon to listen for remote commands')
    // Unlike `auth login`, this flag is optional. Login is interactive and
    // saves a new credential, so a hard gate there is cheap. Daemon start
    // also runs under process launchers that cannot know the webapp
    // sign-in user, so a hard gate here would block those launches. When
    // the flag is supplied, startup enforces it against the backend owner,
    // exactly as login does. When it is absent, startup uses the stored
    // credential and prints the backend-recorded owner prominently, so a
    // mismatch stays visible in launcher logs. Webapp-generated setup
    // commands still always include the flag.
    .option('--owner-user-id <userId>', OWNER_USER_ID_OPTION)
    .option('--background', 'Run the daemon detached under the supervisor')
    .option('--daemon-url <url>', DAEMON_URL_OPTION)
    .option('--format <format>', FORMAT_OPTION, 'text')
    .action(
      async (options: {
        ownerUserId?: string | undefined;
        background?: boolean | undefined;
        daemonUrl?: string | undefined;
        format?: string | undefined;
      }) => {
        // NOTE: do NOT call maybeRequireAuth() here.
        // initDaemon() inside daemonStart() already handles local auth validation
        // (validateAuthentication) and the init retry loop handles backend connectivity.
        // Pre-flight requireAuth() makes a network call and exits on failure, which
        // causes pm2 to restart the daemon in a tight loop when the backend is down.
        if (options.background === true) {
          await runCommand(async () => {
            const { daemonStartBackground } = await import('./index.js');
            return daemonStartBackground({
              ownerUserId: options.ownerUserId,
              daemonUrl: options.daemonUrl,
              format: options.format,
            });
          });
          return;
        }
        const { daemonStart } = await import('./index.js');
        await daemonStart({ ownerUserId: options.ownerUserId });
      }
    );

  daemon
    .command('stop')
    .description('Stop the running machine daemon')
    .action(async () => {
      const { daemonStop } = await import('./index.js');
      await daemonStop();
    });

  daemon
    .command('status')
    .description('Show the machine daemon status')
    .option('--format <format>', FORMAT_OPTION, 'text')
    .option('--daemon-url <url>', DAEMON_URL_OPTION)
    .option('--owner-user-id <userId>', OWNER_USER_ID_OPTION)
    .action(
      async (options: {
        format?: string | undefined;
        daemonUrl?: string | undefined;
        ownerUserId?: string | undefined;
      }) => {
        await runCommand(async () => {
          const { daemonStatus } = await import('./index.js');
          return daemonStatus({
            format: options.format,
            daemonUrl: options.daemonUrl,
            ownerUserId: options.ownerUserId,
          });
        });
      }
    );

  daemonActionOptions(
    daemon.command('restart'),
    'Restart the machine daemon under the supervisor'
  ).action(async (options: DaemonActionOptions) => {
    await runCommand(async () => {
      const { daemonRestart } = await import('./index.js');
      return daemonRestart(options);
    });
  });

  daemonActionOptions(
    daemon.command('update'),
    'Update the chatroom CLI and restart a running daemon'
  ).action(async (options: DaemonActionOptions) => {
    await runCommand(async () => {
      const { daemonUpdate } = await import('./index.js');
      return daemonUpdate(options);
    });
  });

  daemon
    .command('supervise', { hidden: true })
    .description('Run the machine daemon supervisor (internal)')
    .option('--owner-user-id <userId>', OWNER_USER_ID_OPTION)
    .option('--daemon-url <url>', DAEMON_URL_OPTION)
    .action(
      async (options: { ownerUserId?: string | undefined; daemonUrl?: string | undefined }) => {
        const { daemonSupervise } = await import('./index.js');
        const result = await daemonSupervise(options);
        process.exit(result.exitCode);
      }
    );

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
    .action(async (options: { yes?: boolean | undefined }) => {
      const { machineReset } = await import('./index.js');
      await machineReset(options);
    });
}
