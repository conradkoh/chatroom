// fallow-ignore-file complexity code-duplication
/**
 * Registers every agent-facing CLI group on one command surface.
 *
 * Called twice: with the main binding for `chatroom`, and with the breakout
 * binding for `chatroom breakout`. Command names, options and output are shared
 * by construction; only the binding (auth, bound room, invocation text) differs.
 * This mirrors the prompt layer, which reuses each role prompt with a different
 * invocation token.
 */

import type { Command } from 'commander';

import type { CommandBinding } from './command-binding.js';
import { CommandBindingError } from './command-binding.js';
import { collectMultiValueOption } from '../../utils/multi-value-option.js';
import { readHeredocOrFileContent } from '../../utils/read-heredoc-or-file-content.js';
import { readStdin } from '../../utils/stdin.js';
import { registerGenerate3dCommand } from '../generate-3d/index.js';
import { registerGenerateImageCommand } from '../generate-image/index.js';
import { registerChatroomRoleCommand } from '../register-chatroom-role-command.js';
import { registerRemoveImageBackgroundCommand } from '../remove-image-background/remove-image-background-command.js';
import { registerSliceImageCommand } from '../slice-image/slice-command.js';

/**
 * Read the grounding heredoc body from stdin, validating the delimiter. A decode
 * failure prints and exits 1, so the command action stays a straight line.
 */
async function readGroundingStdinBody(): Promise<string> {
  const { decode } = await import('../../utils/serialization/decode/index.js');
  const stdinContent = await readStdin();
  try {
    const { GROUNDING_STDIN_DELIMITER, validateStdinHeredocBody } =
      await import('@workspace/backend/prompts/cli/stdin-heredoc.js');
    const { message } = decode(stdinContent, { singleParam: 'message' });
    validateStdinHeredocBody(message, GROUNDING_STDIN_DELIMITER);
    return message;
  } catch (err) {
    console.error(`❌ Failed to decode stdin: ${(err as Error).message}`);
    process.exit(1);
    return '';
  }
}

export function registerAgentCommands(parent: Command, binding: CommandBinding): void {
  const invocation = binding.invocation;

  /** Surface gate: a binding refusal exits 1 with its code, everything else rethrows. */
  const prepare = async (chatroomId: string, command: string): Promise<void> => {
    try {
      await binding.prepare({ chatroomId, command });
    } catch (error) {
      if (error instanceof CommandBindingError) {
        console.error(`❌ ${error.code}: ${error.message}`);
        process.exit(1);
      }
      throw error;
    }
  };

  // Local asset tools: no --chatroom-id and no Convex call, so neither surface
  // gates them. They are not prepared: on main that would newly require auth for a
  // no-auth command, and on breakout there is no room argument to check. Both
  // surfaces register them so the prompt group list is valid everywhere.
  registerGenerateImageCommand(parent);
  registerGenerate3dCommand(parent);
  registerSliceImageCommand(parent);
  registerRemoveImageBackgroundCommand(parent);

  parent
    .command('register-agent')
    .description('Register agent type for a chatroom role')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Role to register as (e.g., builder, planner)')
    .requiredOption('--type <type>', 'Agent type: remote or custom')
    .option(
      '--allow-type-change',
      'Required for --type=custom when the role is currently bound to a remote machine; explicitly opts into clearing the existing binding.'
    )
    .action(
      async (options: {
        chatroomId: string;
        role: string;
        type: string;
        allowTypeChange?: boolean | undefined;
      }) => {
        await prepare(options.chatroomId, 'register-agent');

        // Validate type
        if (options.type !== 'remote' && options.type !== 'custom') {
          console.error(`❌ Invalid agent type: "${options.type}". Must be "remote" or "custom".`);
          process.exit(1);
        }

        const { registerAgent } = await import('../register-agent/index.js');
        await registerAgent(options.chatroomId, {
          role: options.role,
          type: options.type as 'remote' | 'custom',
          allowTypeChange: options.allowTypeChange,
        });
      }
    );

  parent
    .command('get-next-task')
    .description('Join a chatroom and get the next task')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Role to join as (e.g., builder, planner)')
    .action(async (options: { chatroomId: string; role: string }) => {
      await prepare(options.chatroomId, 'get-next-task');
      const { getNextTask } = await import('../get-next-task/index.js');

      await getNextTask(options.chatroomId, {
        role: options.role,
        surface: binding.surface,
      });
    });

  const handoffCommandGroup = parent
    .command('handoff')
    .description('Complete your task and hand off to the next role');

  handoffCommandGroup
    .command('view-template')
    .description(
      'Print the handoff template for one sender → recipient pair in one conversation mode (requires --from, --to, and --mode)'
    )
    .option('--from <role>', 'Sending role (the role that runs the handoff)')
    .option('--to <role>', 'Receiving role (the --next-role of the handoff)')
    .option('--mode <mode>', 'Conversation mode: chat | code (required)')
    .option('--team-id <teamId>', 'Team id (solo, duo, trio); defaults to duo')
    // --role / --next-role stay declared on the handoff group: when present they
    // are forwarded as legacy flags so the backend can emit the rewritten command.
    // fallow-ignore-next-line complexity
    .action(async function (options: {
      from?: string;
      to?: string;
      mode?: string;
      teamId?: string;
    }) {
      const parentOpts = (this.parent?.opts() ?? {}) as { role?: string; nextRole?: string };
      const { printHandoffViewTemplate } = await import('../handoff/view-template.js');
      printHandoffViewTemplate({
        from: options.from,
        to: options.to,
        mode: options.mode,
        teamId: options.teamId,
        legacyRole: parentOpts.role,
        legacyNextRole: parentOpts.nextRole,
        cli: invocation,
        commandSurface: binding.surface,
      });
    });

  handoffCommandGroup
    .command('list-templates')
    .description(
      'Show the pair descriptor and handoff template for one sender → recipient pair in one conversation mode (requires --from, --to, and --mode; static, no chatroom required)'
    )
    .option('--from <role>', 'Sending role (the role that runs the handoff)')
    .option('--to <role>', 'Receiving role (the --next-role of the handoff)')
    .option('--mode <mode>', 'Conversation mode: chat | code (required)')
    .option('--team-id <teamId>', 'Team id (solo, duo, trio); defaults to duo')
    // --role / --next-role stay declared on the handoff group: when present they
    // are forwarded as legacy flags so the backend can emit the rewritten command.
    // fallow-ignore-next-line complexity
    .action(async function (options: {
      from?: string;
      to?: string;
      mode?: string;
      teamId?: string;
    }) {
      const parentOpts = (this.parent?.opts() ?? {}) as { role?: string; nextRole?: string };
      const { printHandoffListTemplates } = await import('../handoff/list-templates.js');
      printHandoffListTemplates({
        from: options.from,
        to: options.to,
        mode: options.mode,
        teamId: options.teamId,
        legacyRole: parentOpts.role,
        legacyNextRole: parentOpts.nextRole,
        cli: invocation,
        commandSurface: binding.surface,
      });
    });

  handoffCommandGroup
    .option('--chatroom-id <id>', 'Chatroom identifier')
    .option('--role <role>', 'Your role')
    .option('--next-role <nextRole>', 'Role to hand off to')
    .option(
      '--attach-file <path>',
      'File to attach (only with --next-role=user; repeatable, max 10, 10 MiB each)',
      collectMultiValueOption,
      []
    )
    // fallow-ignore-next-line complexity
    .action(
      async (options: {
        chatroomId?: string;
        role?: string;
        nextRole?: string;
        attachFile?: string[] | undefined;
      }) => {
        const missing = [
          ['--chatroom-id', options.chatroomId],
          ['--role', options.role],
          ['--next-role', options.nextRole],
        ].filter(([, value]) => !value);
        if (missing.length > 0) {
          const [flag] = missing[0] as [string];
          console.error(`error: required option '${flag} <...>' not specified`);
          process.exit(1);
        }
        const { chatroomId, role, nextRole } = options as {
          chatroomId: string;
          role: string;
          nextRole: string;
        };

        await prepare(chatroomId, 'handoff');

        // Read message from stdin
        const { decode } = await import('../../utils/serialization/decode/index.js');
        const stdinContent = await readStdin();

        let message: string;
        try {
          const { HANDOFF_STDIN_DELIMITER, validateStdinHeredocBody } =
            await import('@workspace/backend/prompts/cli/stdin-heredoc.js');
          const result = decode(stdinContent, { singleParam: 'message' });
          message = result.message;
          validateStdinHeredocBody(message, HANDOFF_STDIN_DELIMITER);
        } catch (err) {
          console.error(`❌ Failed to decode stdin: ${(err as Error).message}`);
          process.exit(1);
        }

        // Validate that message is not empty
        if (!message || message.trim().length === 0) {
          console.error('❌ Message is empty');
          process.exit(1);
        }

        const { handoff } = await import('../handoff/index.js');
        await handoff(chatroomId, {
          role,
          message,
          nextRole,
          attachFiles: options.attachFile ?? [],
          cliInvocation: invocation,
          commandSurface: binding.surface,
        });
      }
    );

  parent
    .command('notify-user')
    .description(
      'Send the user an update while you keep working (does not complete or transition your task)'
    )
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    // fallow-ignore-next-line complexity
    .action(async (options: { chatroomId: string; role: string }) => {
      await prepare(options.chatroomId, 'notify-user');

      // Read message from stdin
      const { decode } = await import('../../utils/serialization/decode/index.js');
      const stdinContent = await readStdin();

      let message: string;
      try {
        const { NOTIFY_USER_STDIN_DELIMITER, validateStdinHeredocBody } =
          await import('@workspace/backend/prompts/cli/stdin-heredoc.js');
        const result = decode(stdinContent, { singleParam: 'message' });
        message = result.message;
        validateStdinHeredocBody(message, NOTIFY_USER_STDIN_DELIMITER);
      } catch (err) {
        console.error(`❌ Failed to decode stdin: ${(err as Error).message}`);
        process.exit(1);
      }

      // Validate that message is not empty
      if (!message || message.trim().length === 0) {
        console.error('❌ Message is empty');
        console.error(
          `   Usage: ${invocation} notify-user --chatroom-id=<id> --role=<role> << 'CHATROOM_NOTIFY_END'`
        );
        process.exit(1);
      }

      const { notifyUser } = await import('../notify-user/index.js');
      await notifyUser(options.chatroomId, {
        role: options.role,
        message,
        cliInvocation: invocation,
      });
    });

  // ============================================================================
  // PLAN COMMANDS (agent-published phased plans)
  // ============================================================================

  const planCommand = parent
    .command('plan')
    .description('Publish and read agent-authored phased plans');

  planCommand
    .command('view-template')
    .description('Print the plan template (static; no chatroom required)')
    .option('--chatroom-id <id>', 'Ignored (accepted for copy-paste compatibility)')
    .option('--role <role>', 'Ignored (accepted for copy-paste compatibility)')
    .action(async () => {
      const { printPlanViewTemplate } = await import('../plan/view-template.js');
      printPlanViewTemplate();
    });

  planCommand
    .command('publish')
    .description('Publish a phased plan message (reads markdown from stdin)')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .option('--supersedes <planId>', 'Plan message id this plan replaces')
    .action(async (options: { chatroomId: string; role: string; supersedes?: string }) => {
      await prepare(options.chatroomId, 'plan publish');

      const { decode } = await import('../../utils/serialization/decode/index.js');
      const stdinContent = await readStdin();

      let message: string;
      try {
        const { PLAN_STDIN_DELIMITER, validateStdinHeredocBody } =
          await import('@workspace/backend/prompts/cli/stdin-heredoc.js');
        const decoded = decode(stdinContent, { singleParam: 'message' });
        message = decoded.message;
        validateStdinHeredocBody(message, PLAN_STDIN_DELIMITER);
      } catch (err) {
        console.error(`❌ Failed to decode stdin: ${(err as Error).message}`);
        process.exit(1);
      }

      if (!message || message.trim().length === 0) {
        console.error('❌ Plan is empty');
        console.error(
          `   Usage: ${invocation} plan publish --chatroom-id=<id> --role=<role> << 'CHATROOM_PLAN_END'`
        );
        process.exit(1);
      }

      const { publishPlan } = await import('../plan/publish.js');
      await publishPlan(options.chatroomId, {
        role: options.role,
        content: message,
        cliInvocation: invocation,
        ...(options.supersedes ? { supersedesPlanId: options.supersedes } : {}),
      });
    });

  planCommand
    .command('read')
    .description('Read a published plan, or one phase of it')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .option('--role <role>', 'Accepted for compatibility; reading a plan does not need it')
    .requiredOption('--plan-id <id>', 'Plan message id (from plan publish)')
    .option('--phase <id>', 'Phase id to project (e.g. P2)')
    .action(
      async (options: { chatroomId: string; role?: string; planId: string; phase?: string }) => {
        await prepare(options.chatroomId, 'plan read');
        const { readPlan } = await import('../plan/read.js');
        await readPlan(options.chatroomId, {
          role: options.role,
          planId: options.planId,
          ...(options.phase ? { phase: options.phase } : {}),
        });
      }
    );

  // ============================================================================
  // GROUNDING COMMANDS (agent-published neutral observation records)
  // ============================================================================

  const groundingCommand = parent
    .command('grounding')
    .description('Publish and read agent-authored neutral observation records');

  groundingCommand
    .command('view-template')
    .description('Print the grounding template (static; no chatroom required)')
    .option('--chatroom-id <id>', 'Ignored (accepted for copy-paste compatibility)')
    .option('--role <role>', 'Ignored (accepted for copy-paste compatibility)')
    .action(async () => {
      const { printGroundingViewTemplate } = await import('../grounding/view-template.js');
      printGroundingViewTemplate();
    });

  groundingCommand
    .command('publish')
    .description('Publish a grounding message (reads markdown from stdin)')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .action(async (options: { chatroomId: string; role: string }) => {
      await prepare(options.chatroomId, 'grounding publish');
      const message = await readGroundingStdinBody();

      if (!message || message.trim().length === 0) {
        console.error('❌ Grounding is empty');
        console.error(
          `   Usage: ${invocation} grounding publish --chatroom-id=<id> --role=<role> << 'CHATROOM_GROUNDING_END'`
        );
        process.exit(1);
        return;
      }

      const { publishGrounding } = await import('../grounding/publish.js');
      await publishGrounding(options.chatroomId, {
        role: options.role,
        content: message,
        cliInvocation: invocation,
      });
    });

  groundingCommand
    .command('read')
    .description('Read a published grounding')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .option('--role <role>', 'Accepted for compatibility; reading a grounding does not need it')
    .requiredOption('--grounding-id <id>', 'Grounding message id (from grounding publish)')
    .action(async (options: { chatroomId: string; role?: string; groundingId: string }) => {
      await prepare(options.chatroomId, 'grounding read');
      const { readGrounding } = await import('../grounding/read.js');
      await readGrounding(options.chatroomId, {
        role: options.role,
        groundingId: options.groundingId,
      });
    });

  const agenticQueryCommand = parent
    .command('agentic-query')
    .description('Agentic search/ask query commands');

  agenticQueryCommand
    .command('complete')
    .description('Submit the structured agentic query result markdown')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--query-id <id>', 'Agentic query identifier')
    .action(async (options: { chatroomId: string; queryId: string }) => {
      await prepare(options.chatroomId, 'agentic-query complete');

      const { decode } = await import('../../utils/serialization/decode/index.js');
      const stdinContent = await readStdin();

      let result: string;
      try {
        const { AGENTIC_QUERY_STDIN_DELIMITER, validateStdinHeredocBody } =
          await import('@workspace/backend/prompts/cli/stdin-heredoc.js');
        const decoded = decode(stdinContent, { singleParam: 'result' });
        let body = decoded.result;
        body = body.replace(/^(---RESULT---\s*)+/i, '').trim();
        validateStdinHeredocBody(body, AGENTIC_QUERY_STDIN_DELIMITER);
        result = body;
      } catch (err) {
        console.error(`❌ Failed to decode stdin: ${(err as Error).message}`);
        process.exit(1);
      }

      if (!result?.trim()) {
        console.error('❌ Result body is empty');
        process.exit(1);
      }

      const { agenticQueryComplete } = await import('../agentic-query/complete.js');
      await agenticQueryComplete(options.chatroomId, {
        queryId: options.queryId,
        result,
      });
    });

  // ============================================================================
  // BACKLOG COMMANDS (auth required)
  // ============================================================================

  const backlogCommand = parent.command('backlog').description('Manage task queue and backlog');

  backlogCommand
    .command('list')
    .description('List backlog items')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .option('--limit <n>', 'Maximum number of items to show')
    .option('--sort <sort>', 'Sort order: date:desc (default) | priority:desc')
    .option('--filter <filter>', 'Filter: unscored (only items without priority score)')
    .action(
      async (options: {
        chatroomId: string;
        role: string;
        limit?: string | undefined;
        sort?: string | undefined;
        filter?: string | undefined;
      }) => {
        await prepare(options.chatroomId, 'backlog list');
        const { listBacklog } = await import('../backlog/index.js');
        await listBacklog(options.chatroomId, {
          role: options.role,
          limit: options.limit ? parseInt(options.limit, 10) : undefined,
          sort: options.sort as 'date:desc' | 'priority:desc' | undefined,
          filter: options.filter as 'unscored' | undefined,
        });
      }
    );

  backlogCommand
    .command('add')
    .description('Add a backlog item')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role (creator)')
    .option('--content-file <path>', 'Path to file containing task content (or use stdin/heredoc)')
    .action(
      async (options: { chatroomId: string; role: string; contentFile?: string | undefined }) => {
        await prepare(options.chatroomId, 'backlog add');

        let content: string;
        try {
          content = await readHeredocOrFileContent(options, {
            delimiter: (await import('@workspace/backend/prompts/cli/stdin-heredoc.js'))
              .BACKLOG_STDIN_DELIMITER,
            fieldLabel: 'Content',
            emptyMessage:
              'Content is empty. Provide content via --content-file or stdin (heredoc).',
            heredocExampleCommand: `${invocation} backlog add --chatroom-id=<id> --role=<role> << 'CHATROOM_BACKLOG_END'`,
          });
        } catch (err) {
          console.error(`❌ ${(err as Error).message}`);
          process.exit(1);
        }

        const { addBacklog } = await import('../backlog/index.js');
        await addBacklog(options.chatroomId, { role: options.role, content });
      }
    );

  backlogCommand
    .command('update')
    .description('Update the content of an existing backlog item.')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .requiredOption('--backlog-item-id <id>', 'Backlog item ID to update')
    .option('--content-file <path>', 'Path to file containing new content (or use stdin/heredoc)')
    .action(
      async (options: {
        chatroomId: string;
        role: string;
        backlogItemId: string;
        contentFile?: string | undefined;
      }) => {
        await prepare(options.chatroomId, 'backlog update');

        let content: string;
        try {
          content = await readHeredocOrFileContent(options, {
            delimiter: (await import('@workspace/backend/prompts/cli/stdin-heredoc.js'))
              .BACKLOG_STDIN_DELIMITER,
            fieldLabel: 'Content',
            emptyMessage:
              'Content is empty. Provide content via --content-file or stdin (heredoc).',
            heredocExampleCommand: `${invocation} backlog update --chatroom-id=<id> --role=<role> --backlog-item-id=<id> << 'CHATROOM_BACKLOG_END'`,
          });
        } catch (err) {
          console.error(`❌ ${(err as Error).message}`);
          process.exit(1);
        }

        const { updateBacklog } = await import('../backlog/index.js');
        await updateBacklog(options.chatroomId, {
          role: options.role,
          backlogItemId: options.backlogItemId,
          content,
        });
      }
    );

  backlogCommand
    .command('complete')
    .description(
      'Mark a backlog item as complete. Use --force for stuck in_progress/pending tasks.'
    )
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .requiredOption('--backlog-item-id <id>', 'Backlog item ID to complete')
    .option('-f, --force', 'Force complete a stuck in_progress or pending task')
    .action(
      async (options: {
        chatroomId: string;
        role: string;
        backlogItemId: string;
        force?: boolean | undefined;
      }) => {
        await prepare(options.chatroomId, 'backlog complete');
        const { completeBacklog } = await import('../backlog/index.js');
        await completeBacklog(options.chatroomId, options);
      }
    );

  backlogCommand
    .command('reopen')
    .description('Reopen a closed backlog item, returning it to backlog status.')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .requiredOption('--backlog-item-id <id>', 'Backlog item ID to reopen')
    .action(async (options: { chatroomId: string; role: string; backlogItemId: string }) => {
      await prepare(options.chatroomId, 'backlog reopen');
      const { reopenBacklog } = await import('../backlog/index.js');
      await reopenBacklog(options.chatroomId, options);
    });

  backlogCommand
    .command('score')
    .description('Score a backlog item by complexity, value, and priority')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .requiredOption('--backlog-item-id <id>', 'Backlog item ID to score')
    .option('--complexity <level>', 'Complexity level: low, medium, high')
    .option('--value <level>', 'Value level: low, medium, high')
    .option('--priority <n>', 'Priority number (higher = more important)')
    .action(
      async (options: {
        chatroomId: string;
        role: string;
        backlogItemId: string;
        complexity?: string | undefined;
        value?: string | undefined;
        priority?: string | undefined;
      }) => {
        await prepare(options.chatroomId, 'backlog score');
        const { scoreBacklog } = await import('../backlog/index.js');
        await scoreBacklog(options.chatroomId, options);
      }
    );

  backlogCommand
    .command('mark-for-review')
    .description('Mark a backlog item as ready for user review (backlog → pending_user_review)')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .requiredOption('--backlog-item-id <id>', 'Backlog item ID to mark for review')
    .action(async (options: { chatroomId: string; role: string; backlogItemId: string }) => {
      await prepare(options.chatroomId, 'backlog mark-for-review');
      const { markForReviewBacklog } = await import('../backlog/index.js');
      await markForReviewBacklog(options.chatroomId, options);
    });

  backlogCommand
    .command('history')
    .description('View completed and closed backlog items by date range (all statuses)')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .option('--from <date>', 'Start date (YYYY-MM-DD), defaults to 30 days ago')
    .option('--to <date>', 'End date (YYYY-MM-DD), defaults to today')
    .option('--limit <n>', 'Maximum number of items to show')
    .action(
      async (options: {
        chatroomId: string;
        role: string;
        from?: string | undefined;
        to?: string | undefined;
        limit?: string | undefined;
      }) => {
        await prepare(options.chatroomId, 'backlog history');
        const { historyBacklog } = await import('../backlog/index.js');
        await historyBacklog(options.chatroomId, {
          role: options.role,
          from: options.from,
          to: options.to,
          limit: options.limit ? parseInt(options.limit, 10) : undefined,
        });
      }
    );

  backlogCommand
    .command('close')
    .description('Close a backlog item (mark as stale/superseded)')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .requiredOption('--backlog-item-id <id>', 'Backlog item ID to close')
    .requiredOption('--reason <text>', 'Reason for closing (required for audit trail)')
    .action(
      async (options: {
        chatroomId: string;
        role: string;
        backlogItemId: string;
        reason: string;
      }) => {
        await prepare(options.chatroomId, 'backlog close');
        const { closeBacklog } = await import('../backlog/index.js');
        await closeBacklog(options.chatroomId, options);
      }
    );

  backlogCommand
    .command('delete')
    .description('Permanently delete a backlog item (cannot be undone)')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .requiredOption('--backlog-item-id <id>', 'Backlog item ID to delete')
    .action(async (options: { chatroomId: string; role: string; backlogItemId: string }) => {
      await prepare(options.chatroomId, 'backlog delete');
      const { deleteBacklog } = await import('../backlog/index.js');
      await deleteBacklog(options.chatroomId, options);
    });

  backlogCommand
    .command('export')
    .description('Export backlog items to a JSON file')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .option('--path <path>', 'Directory path to export to (default: .chatroom/exports/)')
    .action(async (options: { chatroomId: string; role: string; path?: string | undefined }) => {
      await prepare(options.chatroomId, 'backlog export');
      const { exportBacklog } = await import('../backlog/index.js');
      await exportBacklog(options.chatroomId, { role: options.role, path: options.path });
    });

  backlogCommand
    .command('import')
    .description('Import backlog items from a JSON export file')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .option('--path <path>', 'Directory path to import from (default: .chatroom/exports/)')
    .action(async (options: { chatroomId: string; role: string; path?: string | undefined }) => {
      await prepare(options.chatroomId, 'backlog import');
      const { importBacklog } = await import('../backlog/index.js');
      await importBacklog(options.chatroomId, { role: options.role, path: options.path });
    });

  // ============================================================================
  // TASK COMMANDS (auth required)
  // ============================================================================

  const taskCommand = parent.command('task').description('Manage tasks');

  taskCommand
    .command('read')
    .description('Read task details (optional recovery; harness output marks tasks in_progress)')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role in the chatroom')
    .requiredOption('--task-id <taskId>', 'Task ID to read')
    .action(async (options: { chatroomId: string; role: string; taskId: string }) => {
      await prepare(options.chatroomId, 'task read');
      const { taskRead } = await import('../task/read/index.js');
      await taskRead(options.chatroomId, {
        role: options.role,
        taskId: options.taskId,
        cli: invocation,
      });
    });

  // ============================================================================
  // SKILL COMMANDS (auth required)
  // ============================================================================

  const skillCommand = parent.command('skill').description('Manage and activate chatroom skills');

  skillCommand
    .command('list')
    .description('List available skills for a chatroom')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .action(async (options: { chatroomId: string; role: string }) => {
      await prepare(options.chatroomId, 'skill list');
      const { listSkills } = await import('../skill/index.js');
      await listSkills(options.chatroomId, { role: options.role });
    });

  skillCommand
    .command('activate <skill-name>')
    .description('Activate a named skill in the chatroom')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .action(async (skillName: string, options: { chatroomId: string; role: string }) => {
      await prepare(options.chatroomId, 'skill activate');
      const { activateSkill } = await import('../skill/index.js');
      await activateSkill(options.chatroomId, skillName, { role: options.role });
    });

  // ============================================================================
  // MESSAGES COMMANDS (auth required)
  // ============================================================================

  // Only the main surface registers `send`, so only its description may advertise user ingress.
  const messagesCommand = parent
    .command('messages')
    .description(
      binding.surface === 'main'
        ? 'Read chatroom history by page, and send user messages'
        : 'Read chatroom history by page'
    );

  const withPageSelector = (cmd: Command, defaultBefore: number): Command =>
    cmd
      .option(
        '--page-id <messageId>',
        'Page to start from, identified by its start (user) message id (default: latest page)'
      )
      .option(
        '--before <n>',
        `Also include n pages before the selected page (default: ${defaultBefore}, max 50)`
      )
      .option('--after <n>', 'Also include n pages after the selected page (default: 0, max 50)');

  withPageSelector(
    messagesCommand
      .command('pages')
      .description('List pages: each starts at a user message and runs until the next user message')
      .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
      .requiredOption('--role <role>', 'Your role'),
    9
  ).action(
    async (options: {
      chatroomId: string;
      role: string;
      pageId?: string | undefined;
      before?: string | undefined;
      after?: string | undefined;
    }) => {
      await prepare(options.chatroomId, 'messages pages');
      const { listPages } = await import('../messages/pages.js');
      await listPages(options.chatroomId, options);
    }
  );

  withPageSelector(
    messagesCommand
      .command('download')
      .description('Download the selected page(s) as files for reading and grep')
      .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
      .requiredOption('--role <role>', 'Your role')
      .option('--max-messages <n>', 'Stop after n messages (default: 500, max: 5000)')
      .option(
        '--output-dir <path>',
        'Output directory (default: .chatroom/downloads/messages/<download-id>)'
      ),
    0
  ).action(
    async (options: {
      chatroomId: string;
      role: string;
      pageId?: string | undefined;
      before?: string | undefined;
      after?: string | undefined;
      maxMessages?: string | undefined;
      outputDir?: string | undefined;
    }) => {
      await prepare(options.chatroomId, 'messages download');
      if (options.maxMessages !== undefined) {
        const parsed = Number(options.maxMessages);
        if (!Number.isInteger(parsed) || parsed < 1) {
          console.error('❌ --max-messages must be a positive integer');
          process.exit(1);
        }
      }
      const { downloadMessages } = await import('../messages/download.js');
      await downloadMessages(options.chatroomId, options);
    }
  );

  // User ingress: breakout agents cannot send user messages through the CLI.
  // The backend access policy is the second line of defence.
  if (binding.surface === 'main') {
    messagesCommand
      .command('send')
      .description('Send a user message to a chatroom')
      .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
      .requiredOption('--content <text>', 'Message content')
      .option('--target-role <role>', 'Target role (defaults to team entry point)')
      .action(
        async (options: {
          chatroomId: string;
          content: string;
          targetRole?: string | undefined;
        }) => {
          await prepare(options.chatroomId, 'messages send');
          const { sendUserMessage } = await import('../messages/send.js');
          await sendUserMessage(options.chatroomId, options);
        }
      );
  }

  // ============================================================================
  // DOCUMENT COMMANDS (typed documents: PRD, design, ux-design, research, review, note)
  // ============================================================================

  const documentCommand = parent
    .command('document')
    .description(
      'Publish, revise and read chatroom documents (PRD, design, research, review, note)'
    );

  documentCommand
    .command('view-template')
    .description('Print the document template (static; no chatroom required)')
    .requiredOption(
      '--kind <kind>',
      'Document kind (prd prints the PRD skeleton; other kinds print the kind header)'
    )
    .option('--chatroom-id <id>', 'Ignored (accepted for copy-paste compatibility)')
    .option('--role <role>', 'Ignored (accepted for copy-paste compatibility)')
    .action(async (options: { kind: string }) => {
      const { printDocumentViewTemplate } = await import('../document/view-template.js');
      if (!printDocumentViewTemplate(options.kind, { cli: invocation })) process.exit(1);
    });

  documentCommand
    .command('publish')
    .description('Publish a document (reads markdown from --from-file, or stdin with -)')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .option(
      '--kind <kind>',
      'Document kind: prd, design, ux-design, research, review, note (default: the kind your role owns)'
    )
    .requiredOption('--from-file <path>', 'Markdown file to publish, or - to read stdin')
    .option('--filename <filename>', 'Display filename (default: <kind>.md)')
    .option('--description <description>', 'Optional description')
    .action(
      async (options: {
        chatroomId: string;
        role: string;
        kind?: string | undefined;
        fromFile: string;
        filename?: string | undefined;
        description?: string | undefined;
      }) => {
        await prepare(options.chatroomId, 'document publish');
        const { publishDocument } = await import('../document/write.js');
        await publishDocument(options.chatroomId, {
          role: options.role,
          kind: options.kind,
          fromFile: options.fromFile,
          filename: options.filename,
          description: options.description,
          cliInvocation: invocation,
        });
      }
    );

  documentCommand
    .command('revise')
    .description(
      'Write the next version of a document (reads markdown from --from-file, or stdin with -)'
    )
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .requiredOption('--document-id <id>', 'Document id to revise (from document publish)')
    .requiredOption('--from-file <path>', 'Markdown file with the new body, or - to read stdin')
    .action(
      async (options: {
        chatroomId: string;
        role: string;
        documentId: string;
        fromFile: string;
      }) => {
        await prepare(options.chatroomId, 'document revise');
        const { reviseDocument } = await import('../document/write.js');
        await reviseDocument(options.chatroomId, {
          role: options.role,
          documentId: options.documentId,
          fromFile: options.fromFile,
          cliInvocation: invocation,
        });
      }
    );

  documentCommand
    .command('read')
    .description('Read a document, a plan or a grounding by id')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .option('--role <role>', 'Accepted for compatibility; reading a document does not need it')
    .requiredOption('--document-id <id>', 'Document, plan or grounding id')
    .option('--expect-version <n>', 'Version the package cited; warns when it is no longer latest')
    .action(
      async (options: {
        chatroomId: string;
        role?: string | undefined;
        documentId: string;
        expectVersion?: string | undefined;
      }) => {
        await prepare(options.chatroomId, 'document read');
        const { readDocument } = await import('../document/read.js');
        await readDocument(options.chatroomId, {
          documentId: options.documentId,
          expectVersion: options.expectVersion,
          role: options.role,
        });
      }
    );

  documentCommand
    .command('read-many')
    .description('Read several documents, plans or groundings by id')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .option('--role <role>', 'Accepted for compatibility; reading documents does not need it')
    .option(
      '--document-id <id>',
      'Document, plan or grounding id (can be used multiple times)',
      collectMultiValueOption,
      []
    )
    .action(
      async (options: {
        chatroomId: string;
        role?: string | undefined;
        documentId?: string[] | undefined;
      }) => {
        await prepare(options.chatroomId, 'document read-many');
        const { readManyDocuments } = await import('../document/read.js');
        await readManyDocuments(options.chatroomId, {
          documentIds: options.documentId ?? [],
          role: options.role,
        });
      }
    );

  documentCommand
    .command('list')
    .description('List the latest version of every document in the chatroom')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .option('--role <role>', 'Accepted for compatibility; listing documents does not need it')
    .option(
      '--kind <kind>',
      'Only documents of this kind: prd, design, ux-design, research, review, note'
    )
    .option('--limit <n>', 'Maximum rows to print (the backend caps it at 100)')
    .action(
      async (options: {
        chatroomId: string;
        role?: string | undefined;
        kind?: string | undefined;
        limit?: string | undefined;
      }) => {
        await prepare(options.chatroomId, 'document list');
        const { listDocuments } = await import('../document/list.js');
        await listDocuments(options.chatroomId, {
          kind: options.kind,
          limit: options.limit,
          role: options.role,
        });
      }
    );

  // ============================================================================
  // ARTIFACT COMMANDS (auth required)
  // ============================================================================

  const artifactCommand = parent.command('artifact').description('Manage artifacts for handoffs');

  artifactCommand
    .command('create')
    .description('Create a new artifact from a file')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .requiredOption('--from-file <path>', 'Path to file containing artifact content')
    .requiredOption('--filename <filename>', 'Display filename for the artifact')
    .option('--description <description>', 'Optional description of the artifact')
    .action(
      async (options: {
        chatroomId: string;
        role: string;
        fromFile: string;
        filename: string;
        description?: string | undefined;
      }) => {
        await prepare(options.chatroomId, 'artifact create');
        const { createArtifact } = await import('../artifact/index.js');
        await createArtifact(options.chatroomId, options);
      }
    );

  artifactCommand
    .command('view')
    .description('View a single artifact')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--artifact-id <id>', 'Artifact identifier')
    .requiredOption('--role <role>', 'Your role')
    .action(async (options: { chatroomId: string; artifactId: string; role: string }) => {
      await prepare(options.chatroomId, 'artifact view');
      const { viewArtifact } = await import('../artifact/index.js');
      await viewArtifact(options.chatroomId, {
        role: options.role,
        artifactId: options.artifactId,
      });
    });

  artifactCommand
    .command('view-many')
    .description('View multiple artifacts')
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role')
    .option(
      '--artifact <artifactId>',
      'Artifact ID to view (can be used multiple times)',
      collectMultiValueOption,
      []
    )
    .action(
      async (options: { chatroomId: string; role: string; artifact?: string[] | undefined }) => {
        await prepare(options.chatroomId, 'artifact view-many');
        const { viewManyArtifacts } = await import('../artifact/index.js');
        await viewManyArtifacts(options.chatroomId, {
          role: options.role,
          artifactIds: options.artifact || [],
        });
      }
    );

  registerChatroomRoleCommand(parent, {
    name: 'get-system-prompt',
    description: 'Fetch the system prompt for your role in a chatroom',
    prepare: (chatroomId) => prepare(chatroomId, 'get-system-prompt'),
    run: async (chatroomId, { role }) => {
      const { getSystemPrompt } = await import('../get-system-prompt/index.js');
      await getSystemPrompt(chatroomId, { role });
    },
  });

  registerChatroomRoleCommand(parent, {
    name: 'get-role-guidance',
    description: 'Fetch role-specific operating-model guidance for your role in a chatroom',
    prepare: (chatroomId) => prepare(chatroomId, 'get-role-guidance'),
    run: async (chatroomId, { role }) => {
      const { getRoleGuidance } = await import('../get-role-guidance/index.js');
      await getRoleGuidance(chatroomId, { role });
    },
  });
}
