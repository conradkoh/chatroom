/**
 * Binds one agent-command surface to its runtime environment.
 *
 * `main` runs on the host with the CLI login session and refuses inside a
 * breakout shell. `breakout` runs inside a room container, takes the
 * room-scoped session from `CHATROOM_BREAKOUT_SESSION`, and refuses when the
 * targeted `--chatroom-id` is not the bound room. Together with the backend
 * access policy this keeps the two surfaces from writing to each other's rooms.
 */

export type CommandSurface = 'main' | 'breakout';

/** Env names the container carries to bind a `chatroom breakout` shell to its room. */
export const BREAKOUT_ENV = {
  session: 'CHATROOM_BREAKOUT_SESSION',
  chatroomId: 'CHATROOM_BREAKOUT_CHATROOM_ID',
  gatewayUrl: 'CHATROOM_BREAKOUT_GATEWAY_URL',
} as const;

export type CommandBindingErrorCode =
  'BREAKOUT_COMMANDS_REQUIRED' | 'BREAKOUT_CREDENTIAL_MISSING' | 'BREAKOUT_ROOM_MISMATCH';

/** A refusal that the command registration turns into stderr + exit 1. */
export class CommandBindingError extends Error {
  constructor(
    readonly code: CommandBindingErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'CommandBindingError';
  }
}

export interface CommandBindingPrepareInput {
  readonly chatroomId: string;
  /** Command path after the surface token, e.g. `handoff` or `backlog add`. */
  readonly command?: string | undefined;
}

export interface CommandBinding {
  readonly surface: CommandSurface;
  /** Printed in CLI hints: `chatroom` or `chatroom breakout`. */
  readonly invocation: string;
  /** Runs before every agent command action. Throws a CLI error → exit 1. */
  prepare(input: CommandBindingPrepareInput): Promise<void>;
}

/** Refuse on the main surface when the shell is bound to a breakout room. */
export function createMainCommandBinding(deps: {
  maybeRequireAuth: () => Promise<void>;
  env: NodeJS.ProcessEnv;
}): CommandBinding {
  return {
    surface: 'main',
    invocation: 'chatroom',
    async prepare({ command }) {
      const session = deps.env[BREAKOUT_ENV.session];
      if (session) {
        const room = deps.env[BREAKOUT_ENV.chatroomId] ?? '<chatroom-id>';
        const target = command ? `chatroom breakout ${command}` : 'chatroom breakout <command>';
        throw new CommandBindingError(
          'BREAKOUT_COMMANDS_REQUIRED',
          `This shell is bound to breakout room ${room}; run \`${target}\` instead.`
        );
      }
      await deps.maybeRequireAuth();
    },
  };
}

/** Bind to the room carried by the container env and install its session. */
export function createBreakoutCommandBinding(deps: {
  env: NodeJS.ProcessEnv;
  setSessionOverride: (sessionId: string) => void;
}): CommandBinding {
  return {
    surface: 'breakout',
    invocation: 'chatroom breakout',
    async prepare({ chatroomId }) {
      const session = deps.env[BREAKOUT_ENV.session];
      const boundRoom = deps.env[BREAKOUT_ENV.chatroomId];
      if (!session || !boundRoom) {
        throw new CommandBindingError(
          'BREAKOUT_CREDENTIAL_MISSING',
          'Breakout commands run only inside a breakout room container (missing CHATROOM_BREAKOUT_SESSION / CHATROOM_BREAKOUT_CHATROOM_ID).'
        );
      }
      if (chatroomId !== boundRoom) {
        throw new CommandBindingError(
          'BREAKOUT_ROOM_MISMATCH',
          `This breakout shell is bound to room ${boundRoom}, but the command targets ${chatroomId}.`
        );
      }
      deps.setSessionOverride(session);
    },
  };
}
