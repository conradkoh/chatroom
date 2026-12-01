#!/usr/bin/env node
// fallow-ignore-file code-duplication
/**
 * Chatroom CLI
 *
 * CLI for multi-agent chatroom collaboration.
 * Run `chatroom --help` for usage information.
 */

import { Command } from 'commander';

import {
  createBreakoutCommandBinding,
  createMainCommandBinding,
} from './commands/agent-command-surface/command-binding.js';
import { registerAgentCommands } from './commands/agent-command-surface/register-agent-commands.js';
import { registerChatroomTransferCommands } from './commands/chatroom-transfer/register.js';
import { registerRemoveImageBackgroundFalCommand } from './commands/remove-image-background/remove-image-background-fal-command.js';
import { setSessionOverride } from './infrastructure/auth/session-override.js';
import { getVersion } from './version.js';

const program = new Command();

program
  .name('chatroom')
  .description('CLI for multi-agent chatroom collaboration')
  .version(getVersion())
  .option('--skip-auth', 'Skip authentication check (development only)');

// Helper to check if auth should be skipped
function shouldSkipAuth(): boolean {
  // Check global options
  const opts = program.opts();
  return opts.skipAuth === true;
}

// Helper to conditionally require auth
async function maybeRequireAuth(): Promise<void> {
  if (shouldSkipAuth()) {
    console.log('⚠️  Skipping authentication (--skip-auth flag)');
    return;
  }
  const { requireAuth } = await import('./infrastructure/auth/middleware.js');
  await requireAuth();
}

// ============================================================================
// AUTH COMMANDS (no auth required)
// ============================================================================

const authCommand = program.command('auth').description('Manage CLI authentication');

authCommand
  .command('login')
  .description('Authenticate the CLI via browser')
  .option('-f, --force', 'Re-authenticate even if already logged in')
  .action(async (options: { force?: boolean | undefined }) => {
    const { authLogin } = await import('./commands/auth-login/index.js');
    await authLogin(options);
  });

authCommand
  .command('logout')
  .description('Clear CLI authentication')
  .action(async () => {
    const { authLogout } = await import('./commands/auth-logout/index.js');
    await authLogout();
  });

authCommand
  .command('status')
  .description('Show current authentication status')
  .action(async () => {
    const { authStatus } = await import('./commands/auth-status/index.js');
    await authStatus();
  });

// ============================================================================
// UPDATE COMMAND (no auth required)
// ============================================================================

program
  .command('update')
  .description('Update the CLI to the latest version')
  .action(async () => {
    const { update } = await import('./commands/update/index.js');
    await update();
  });

// ============================================================================
// DIAGNOSTIC COMMANDS (local daemon state and logs)
// ============================================================================

program
  .command('debug')
  .description('Dump local daemon state for a chatroom as JSON')
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .option('--port <port>', 'Local daemon web port')
  .option('--output <path>', 'Write the JSON dump to a file')
  .action(async (options: { chatroomId: string; port?: string; output?: string }) => {
    const { debugDaemon } = await import('./commands/diagnostics/index.js');
    await debugDaemon({
      chatroomId: options.chatroomId,
      port: options.port ? Number(options.port) : undefined,
      output: options.output,
    });
  });

program
  .command('logs')
  .description('Show daemon logs for a chatroom (defaults to the last hour)')
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .option('--since <duration>', 'Time window, e.g. 15m, 1h, or 2d', '1h')
  .option('--from <timestamp>', 'Start time as epoch milliseconds or ISO timestamp')
  .option('--to <timestamp>', 'End time as epoch milliseconds or ISO timestamp')
  .option('--source <source>', 'Filter by log source')
  .option('--role <role>', 'Filter by agent role')
  .option('--harness <harness>', 'Filter by harness')
  .option('--limit <n>', 'Keep only the newest N matching entries')
  .option('--format <format>', 'Output format: text or json', 'text')
  .option('--output <path>', 'Write output to a file')
  .action(
    async (options: {
      chatroomId: string;
      since: string;
      from?: string;
      to?: string;
      source?: string;
      role?: string;
      harness?: string;
      limit?: string;
      format: string;
      output?: string;
    }) => {
      if (options.format !== 'text' && options.format !== 'json') {
        throw new Error('--format must be text or json');
      }
      const { logs } = await import('./commands/diagnostics/index.js');
      await logs({
        chatroomId: options.chatroomId,
        since: options.since,
        from: options.from,
        to: options.to,
        source: options.source,
        role: options.role,
        harness: options.harness,
        limit: options.limit,
        format: options.format,
        output: options.output,
      });
    }
  );

// ============================================================================
// USER COMMANDS (no auth required)
// ============================================================================

program
  .command('init')
  .description('Initialize chatroom integration in your project')
  .option('--dir <path>', 'Directory to initialize (default: current directory)')
  .action(async (options: { dir?: string | undefined }) => {
    const { init } = await import('./commands/init/index.js');
    await init({ dir: options.dir });
  });

// ============================================================================
// TOOL COMMANDS (no auth required — agents run tools locally)
// ============================================================================

const toolCommand = program.command('tool').description('Built-in tools for agent workflows');

toolCommand
  .command('parse-pdf')
  .description('Parse a PDF file and extract text content to a temp file')
  .requiredOption('--input <path-or-url>', 'PDF file path or URL')
  .option('--working-dir <dir>', 'Working directory for output', process.cwd())
  .action(async (options: { input: string; workingDir: string }) => {
    const { parsePdf } = await import('./tools/parse-pdf/index.js');
    const result = await parsePdf(options.input, options.workingDir);
    console.log(result.message);
    process.exit(result.success ? 0 : 1);
  });

registerRemoveImageBackgroundFalCommand(program);
registerChatroomTransferCommands(program, maybeRequireAuth);

// ============================================================================
// AGENT COMMAND SURFACES
// ============================================================================

// The agent-facing groups are registered on two surfaces: `chatroom <group>` for
// the host CLI and `chatroom breakout <group>` for commands run inside a breakout
// room container. Only the command binding differs (see agent-command-surface/).
const mainBinding = createMainCommandBinding({ maybeRequireAuth, env: process.env });
registerAgentCommands(program, mainBinding);

const breakoutCommand = program
  .command('breakout')
  .description('Commands for agents inside a breakout room container');
registerAgentCommands(
  breakoutCommand,
  createBreakoutCommandBinding({ env: process.env, setSessionOverride })
);

const teamCommand = program.command('team').description('Manage chatroom team configuration');

teamCommand
  .command('list')
  .description('List available team presets')
  .action(async () => {
    await maybeRequireAuth();
    const { listTeamPresets } = await import('./commands/team/index.js');
    await listTeamPresets();
  });

/** Runs an agent admin command. Failures print a readable message and exit 1. */
async function runAgentCommand(run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    const { getErrorMessage } = await import('./utils/convex-error.js');
    console.error(`❌ ${getErrorMessage(error)}`);
    process.exit(1);
  }
}

const agentCommand = program.command('agent').description('Manage agent harness and lifecycle');
const agentConfigCommand = agentCommand.command('config').description('Agent configuration');

agentConfigCommand
  .command('get')
  .description('Show agent configuration for a role')
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .requiredOption('--role <role>', 'Agent role')
  .action(async (options: { chatroomId: string; role: string }) => {
    await maybeRequireAuth();
    const { getAgentConfig } = await import('./commands/agent/index.js');
    await getAgentConfig(options.chatroomId, options.role);
  });

agentConfigCommand
  .command('set')
  .description("Set an agent's harness and model; restarts the agent only if they changed")
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .requiredOption('--role <role>', 'Agent role')
  .requiredOption('--harness <harness>', 'Agent harness')
  .requiredOption('--model <model>', 'Model identifier')
  .action(async (options: { chatroomId: string; role: string; harness: string; model: string }) =>
    runAgentCommand(async () => {
      await maybeRequireAuth();
      const { setAgentConfig } = await import('./commands/agent/index.js');
      await setAgentConfig(options.chatroomId, {
        role: options.role,
        harness: options.harness,
        model: options.model,
      });
    })
  );

agentConfigCommand
  .command('models')
  .description('List the harnesses and models available to an agent role on its machine')
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .requiredOption('--team <teamId>', 'Team the role belongs to')
  .requiredOption('--role <role>', 'Agent role')
  .option('--harness <harness>', 'Only list models for this harness')
  .action(
    async (options: {
      chatroomId: string;
      team: string;
      role: string;
      harness?: string | undefined;
    }) =>
      runAgentCommand(async () => {
        await maybeRequireAuth();
        const { listAgentModels } = await import('./commands/agent/index.js');
        await listAgentModels(options.chatroomId, {
          team: options.team,
          role: options.role,
          harness: options.harness,
        });
      })
  );

agentCommand
  .command('list')
  .description(
    'List the chatroom team roles with status, harness, model, machine and working directory'
  )
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .action(async (options: { chatroomId: string }) =>
    runAgentCommand(async () => {
      await maybeRequireAuth();
      const { listAgents } = await import('./commands/agent/index.js');
      await listAgents(options.chatroomId);
    })
  );

agentCommand
  .command('start')
  .description('Start a configured remote agent')
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .requiredOption('--role <role>', 'Agent role')
  .option('--harness <harness>', 'Agent harness override')
  .option('--model <model>', 'Model identifier override')
  .option('--working-dir <dir>', 'Agent working directory override')
  .action(
    async (options: {
      chatroomId: string;
      role: string;
      harness?: string | undefined;
      model?: string | undefined;
      workingDir?: string | undefined;
    }) => {
      await maybeRequireAuth();
      const { startAgent } = await import('./commands/agent/index.js');
      await startAgent(options.chatroomId, options);
    }
  );

teamCommand
  .command('get')
  .description('Show the current team configuration')
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .action(async (options: { chatroomId: string }) => {
    await maybeRequireAuth();
    const { getTeam } = await import('./commands/team/index.js');
    await getTeam(options.chatroomId);
  });

teamCommand
  .command('set')
  .description('Set the team preset for a chatroom')
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .requiredOption('--team <id>', 'Team preset (duo|solo|trio)')
  .action(async (options: { chatroomId: string; team: string }) => {
    await maybeRequireAuth();
    const { setTeam } = await import('./commands/team/index.js');
    await setTeam(options.chatroomId, options.team);
  });

// ============================================================================
// WORKSPACE COMMANDS (auth required)
// ============================================================================

const workspaceCommand = program
  .command('workspace')
  .description('Workspace file tree debugging and maintenance');

const workspaceFileTreeCommand = workspaceCommand
  .command('file-tree')
  .description('Workspace file tree daemon sync');

workspaceFileTreeCommand
  .command('request')
  .description('Request daemon file tree sync (same mutation as webapp refresh)')
  .requiredOption('--machine-id <id>', 'Machine identifier')
  .requiredOption('--working-dir <path>', 'Workspace working directory')
  .option('--force', 'Force reconciliation walk (explicit recovery)')
  .action(
    async (options: { machineId: string; workingDir: string; force?: boolean | undefined }) => {
      await maybeRequireAuth();
      const { requestWorkspaceFileTreeFromCli } = await import('./commands/workspace/index.js');
      const result = await requestWorkspaceFileTreeFromCli(options.machineId, options.workingDir, {
        force: options.force,
      });
      console.log(`✅ File tree request: ${result.status}`);
    }
  );

workspaceFileTreeCommand
  .command('status')
  .description('Show checkpoint, manifest, and pending daemon requests for debugging')
  .requiredOption('--machine-id <id>', 'Machine identifier')
  .requiredOption('--working-dir <path>', 'Workspace working directory')
  .action(async (options: { machineId: string; workingDir: string }) => {
    await maybeRequireAuth();
    const { getWorkspaceFileTreeStatusFromCli } = await import('./commands/workspace/index.js');
    const status = await getWorkspaceFileTreeStatusFromCli(options.machineId, options.workingDir);
    console.log(JSON.stringify(status, null, 2));
  });

// ============================================================================
// CONTEXT COMMANDS (auth required)
// ============================================================================

const contextCommand = program
  .command('context')
  .description('Read and inspect chatroom context (read-only)');

contextCommand
  .command('read')
  .description('Read context for your role (conversation history, tasks, status)')
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .requiredOption('--role <role>', 'Your role')
  .action(async (options: { chatroomId: string; role: string }) => {
    await maybeRequireAuth();
    const { readContext } = await import('./commands/context/index.js');
    await readContext(options.chatroomId, options);
  });

contextCommand
  .command('list')
  .description('List recent contexts for a chatroom')
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .requiredOption('--role <role>', 'Your role')
  .option('--limit <n>', 'Maximum number of contexts to show (default: 10)')
  .action(async (options: { chatroomId: string; role: string; limit?: string | undefined }) => {
    await maybeRequireAuth();
    const { listContexts } = await import('./commands/context/index.js');
    await listContexts(options.chatroomId, {
      role: options.role,
      limit: options.limit ? parseInt(options.limit, 10) : 10,
    });
  });

contextCommand
  .command('inspect')
  .description('View a specific context with staleness information')
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .requiredOption('--role <role>', 'Your role')
  .requiredOption('--context-id <contextId>', 'Context ID to inspect')
  .action(async (options: { chatroomId: string; role: string; contextId: string }) => {
    await maybeRequireAuth();
    const { inspectContext } = await import('./commands/context/index.js');
    await inspectContext(options.chatroomId, options);
  });

// ============================================================================
// GUIDELINES COMMANDS (auth required)
// ============================================================================

const guidelinesCommand = program
  .command('guidelines')
  .description('View review guidelines by type');

guidelinesCommand
  .command('view')
  .description('View guidelines for a specific review type')
  .requiredOption('--type <type>', 'Guideline type (coding|security|design|performance|all)')
  .action(async (options: { type: string }) => {
    await maybeRequireAuth();
    const { viewGuidelines } = await import('./commands/guidelines/index.js');
    await viewGuidelines(options);
  });

guidelinesCommand
  .command('list')
  .description('List available guideline types')
  .action(async () => {
    await maybeRequireAuth();
    const { listGuidelineTypes } = await import('./commands/guidelines/index.js');
    await listGuidelineTypes();
  });

// ============================================================================
// INTEGRATIONS COMMANDS (auth required)
// ============================================================================

const integrationsCommand = program
  .command('integrations')
  .description('Chat platform integrations for a chatroom (read-only)');

integrationsCommand
  .command('list')
  .description(
    "List a chatroom's integrations (ID, platform, name, description, status, chat ID). Never prints secrets."
  )
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .option('--platform <platform>', 'Only show integrations for this platform (e.g. telegram)')
  .option('--format <format>', 'Output format: text or json', 'text')
  .action(async (options: { chatroomId: string; platform?: string; format: string }) => {
    if (options.format !== 'text' && options.format !== 'json') {
      throw new Error('--format must be text or json');
    }
    await maybeRequireAuth();
    const { listIntegrations } = await import('./commands/integrations/index.js');
    await listIntegrations({
      chatroomId: options.chatroomId,
      platform: options.platform,
      format: options.format,
    });
  });

// ============================================================================
// TELEGRAM COMMANDS (auth required)
// ============================================================================

const telegramCommand = program.command('telegram').description('Telegram integration commands');

telegramCommand
  .command('send-message')
  .description('Send a message to a connected Telegram integration')
  .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
  .requiredOption(
    '--integration-id <id>',
    'Telegram integration ID (find it with: chatroom integrations list --chatroom-id=<id> --platform=telegram)'
  )
  .requiredOption('--message <text>', 'Message to send')
  .option('--role <role>', 'Sender role label shown as [role] (default: user)')
  .action(
    async (options: {
      chatroomId: string;
      integrationId: string;
      message: string;
      role?: string | undefined;
    }) => {
      await maybeRequireAuth();
      const { sendMessage } = await import('./commands/telegram/index.js');
      await sendMessage(options);
    }
  );

// ============================================================================
// MACHINE COMMANDS (auth required)
// ============================================================================

const machineCommand = program
  .command('machine')
  .description('Machine daemon management for remote agent control');

const daemonCommand = machineCommand.command('daemon').description('Manage the machine daemon');

daemonCommand
  .command('start')
  .description('Start the machine daemon to listen for remote commands')
  .action(async () => {
    // NOTE: do NOT call maybeRequireAuth() here.
    // initDaemon() inside daemonStart() already handles local auth validation
    // (validateAuthentication) and the init retry loop handles backend connectivity.
    // Pre-flight requireAuth() makes a network call and exits on failure, which
    // causes pm2 to restart the daemon in a tight loop when the backend is down.
    const { daemonStart } = await import('./commands/machine/index.js');
    await daemonStart();
  });

daemonCommand
  .command('stop')
  .description('Stop the running machine daemon')
  .action(async () => {
    const { daemonStop } = await import('./commands/machine/index.js');
    await daemonStop();
  });

daemonCommand
  .command('status')
  .description('Check if the machine daemon is running')
  .action(async () => {
    const { daemonStatus } = await import('./commands/machine/index.js');
    await daemonStatus();
  });

const harnessCommand = machineCommand.command('harness').description('Manage agent harnesses');

harnessCommand
  .command('status')
  .description('List all registered harnesses and their detection status on this machine')
  .action(async () => {
    const { harnessStatus } = await import('./commands/machine/index.js');
    await harnessStatus();
  });

// ----------------------------------------------------------------------------
// Breakout credential: local store, no session required (see the help text).
// ----------------------------------------------------------------------------

const breakoutCredentialCommand = machineCommand
  .command('breakout-credential')
  .description('Store or remove a provider credential used by breakout room containers');

const BREAKOUT_CREDENTIAL_HELP = `
The secret is read from piped stdin until EOF, or from a hidden prompt in a
terminal. It is never accepted as a command-line option and is never printed.
A pipe read is announced immediately; both modes allow 600 seconds in total for
credential input, including a slow browser setup. Override that limit with
--input-timeout-seconds <seconds> (1–86400). In a terminal, Enter or Ctrl-D
submits and Ctrl-C cancels (exit 130).

  claude setup-token | chatroom machine breakout-credential set
  chatroom machine breakout-credential set --api-key   # ANTHROPIC_API_KEY instead
  printenv OPENCODE_API_KEY | chatroom machine breakout-credential set --provider opencode
  chatroom machine breakout-credential status
  chatroom machine breakout-credential remove [--provider opencode]

Providers: anthropic (default) stores a Claude setup token or API key; opencode
stores an OpenCode API key (OPENCODE_API_KEY), used by the OpenCode and Pi agents.

It is stored only on this machine (~/.chatroom/breakout/credentials.json, mode
0600) for the current Convex environment. A legacy claude-credential.json is still
read for anthropic. The chatroom backend records only whether a credential is
configured and its kind.

set and remove print local confirmation before reporting that presence to the
backend. The report is limited to 10 seconds: a confirmed report exits 0, while a
failed or timed-out report exits 1, keeps the local change, and names the command
to retry. A timeout means the server's result was not confirmed. Unregistered or
unauthenticated local setups still exit 0 with instructions. Local success alone
does not validate the token with the provider.

Compliance: Anthropic documents that Agent SDK products should authenticate with
API keys. The OAuth token path is the default because it needs no API key; use
--api-key where your organisation requires API-key authentication.
`;

/** Runs a credential action. A typed error prints its message and exits with its code. */
async function runBreakoutCredentialCommand(run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    const { BreakoutCredentialCommandError } =
      await import('./commands/machine/breakout-credential.js');
    if (error instanceof BreakoutCredentialCommandError) {
      console.error(`❌ ${error.message}`);
      process.exit(error.exitCode);
    }
    throw error;
  }
}

breakoutCredentialCommand
  .command('set')
  .description('Store a breakout provider credential (reads the secret from stdin)')
  .option('--provider <provider>', 'Credential provider: anthropic (default) or opencode')
  .option(
    '--api-key',
    'Store an Anthropic API key instead of a Claude setup token (anthropic only)'
  )
  .option(
    '--input-timeout-seconds <seconds>',
    'Maximum total credential input wait in seconds (1–86400; default: 600)',
    Number
  )
  .addHelpText('after', BREAKOUT_CREDENTIAL_HELP)
  .action(
    async (options: {
      apiKey?: boolean | undefined;
      provider?: string | undefined;
      inputTimeoutSeconds?: number | undefined;
    }) =>
      runBreakoutCredentialCommand(async () => {
        const { breakoutCredentialSet } = await import('./commands/machine/breakout-credential.js');
        await breakoutCredentialSet({
          apiKey: options.apiKey === true,
          provider: options.provider,
          inputTimeoutSeconds: options.inputTimeoutSeconds,
        });
      })
  );

breakoutCredentialCommand
  .command('remove')
  .description('Remove a stored breakout provider credential')
  .option('--provider <provider>', 'Credential provider: anthropic (default) or opencode')
  .action(async (options: { provider?: string | undefined }) =>
    runBreakoutCredentialCommand(async () => {
      const { breakoutCredentialRemove } =
        await import('./commands/machine/breakout-credential.js');
      await breakoutCredentialRemove({ provider: options.provider });
    })
  );

breakoutCredentialCommand
  .command('status')
  .description('Report the stored credential for every breakout provider')
  .action(async () =>
    runBreakoutCredentialCommand(async () => {
      const { breakoutCredentialStatus } =
        await import('./commands/machine/breakout-credential.js');
      await breakoutCredentialStatus();
    })
  );

// Centralized lifecycle heartbeat — fires before every chatroom-aware command.
// This replaces the per-handler sendLifecycleHeartbeat calls and also covers
// commands like `messages pages`, `messages download` and `backlog` that previously had no coverage.
program.hook('preAction', async (_thisCommand, actionCommand) => {
  // `agent config *` names a target role, not the caller: it must not mark that role as seen.
  if (actionCommand.parent?.name() === 'config' && actionCommand.parent.parent?.name() === 'agent')
    return;
  const opts = actionCommand.opts();
  const chatroomId = opts['chatroomId'] as string | undefined;
  const role = opts['role'] as string | undefined;
  if (!chatroomId || !role) return;

  // Lazily import to avoid circular deps at module load time
  const { getSessionId } = await import('./infrastructure/auth/storage.js');
  const { getConvexClient } = await import('./infrastructure/convex/client.js');
  const { sendLifecycleHeartbeat } = await import('./infrastructure/lifecycle-heartbeat.js');

  const sessionId = await getSessionId();
  if (!sessionId) return; // not authed yet — skip silently

  const client = await getConvexClient();
  // Presence-only heartbeat — omit action so join skips no-op lastSeenAction patches.
  sendLifecycleHeartbeat(client, { sessionId, chatroomId, role });
});

program.parse();
