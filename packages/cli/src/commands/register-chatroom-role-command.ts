import type { Command } from 'commander';

type ChatroomRoleCommandOptions = { chatroomId: string; role: string };

/**
 * Register a chatroom+role CLI command with shared options and a surface gate.
 * `prepare` is the command binding's gate (auth on main, room binding on breakout).
 */
export function registerChatroomRoleCommand(
  program: Command,
  config: {
    name: string;
    description: string;
    prepare: (chatroomId: string) => Promise<void>;
    run: (chatroomId: string, options: Pick<ChatroomRoleCommandOptions, 'role'>) => Promise<void>;
  }
): void {
  program
    .command(config.name)
    .description(config.description)
    .requiredOption('--chatroom-id <id>', 'Chatroom identifier')
    .requiredOption('--role <role>', 'Your role (e.g., planner, builder)')
    .action(async (options: ChatroomRoleCommandOptions) => {
      await config.prepare(options.chatroomId);
      await config.run(options.chatroomId, { role: options.role });
    });
}
