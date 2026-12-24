import type { Id } from '@workspace/backend/convex/_generated/dataModel';

/** Discriminator literals — extend with future variants here. */
export type SavedCommandType = 'prompt';

/** Scope for saved commands. */
export type SavedCommandScope = 'user' | 'chatroom';

/** Variant: free-form prompt sent as a chat message. */
export interface SavedPromptCommand {
  _id: Id<'chatroom_savedCommands'>;
  type: 'prompt';
  scope: SavedCommandScope;
  name: string;
  prompt: string;
}

/** Discriminated union of all saved-command variants. */
export type SavedCommand = SavedPromptCommand;

/** Input shape for `createSavedCommand` (no `_id`, server fills metadata). */
export type SavedCommandCreateInput = {
  type: 'prompt';
  scope: SavedCommandScope;
  name: string;
  prompt: string;
};

/** Input shape for `updateSavedCommand`'s `command` arg. */
export type SavedCommandUpdateInput = { type: 'prompt'; prompt: string };

export const SAVED_COMMAND_TYPES = ['prompt'] as const satisfies readonly SavedCommandType[];

export const SAVED_COMMAND_TYPE_LABELS: Record<SavedCommandType, string> = {
  prompt: 'Message Prompt',
};

export const SAVED_COMMAND_SCOPES = [
  'user',
  'chatroom',
] as const satisfies readonly SavedCommandScope[];

// fallow-ignore-next-line unused-export
export const SAVED_COMMAND_SCOPE_LABELS: Record<SavedCommandScope, string> = {
  user: 'User (all chatrooms)',
  chatroom: 'Chatroom only',
};

// fallow-ignore-next-line unused-export
export const SAVED_COMMAND_SCOPE_SHORT_LABELS: Record<SavedCommandScope, string> = {
  user: 'User',
  chatroom: 'Chatroom',
};

// fallow-ignore-next-line unused-export
export const SAVED_COMMAND_SCOPE_HINTS: Record<SavedCommandScope, string> = {
  user: 'Available in all your chatrooms.',
  chatroom: 'Available only in this chatroom.',
};

/** Scope option labels in an ephemeral chatroom. The chatroom scope targets the main chatroom. */
// fallow-ignore-next-line unused-export
export const EPHEMERAL_SAVED_COMMAND_SCOPE_LABELS: Record<SavedCommandScope, string> = {
  user: 'User (all chatrooms)',
  chatroom: 'Chatroom (main chatroom)',
};

/** Scope hint lines in an ephemeral chatroom. */
// fallow-ignore-next-line unused-export
export const EPHEMERAL_SAVED_COMMAND_SCOPE_HINTS: Record<SavedCommandScope, string> = {
  user: 'Available in all your chatrooms.',
  chatroom: 'Available in the main chatroom and its ephemeral chatrooms.',
};

/** Scope option label for the open chatroom kind. A main chatroom keeps the existing label. */
export function savedCommandScopeLabel(
  scope: SavedCommandScope,
  isEphemeralChatroom: boolean
): string {
  return isEphemeralChatroom
    ? EPHEMERAL_SAVED_COMMAND_SCOPE_LABELS[scope]
    : SAVED_COMMAND_SCOPE_LABELS[scope];
}

/** Scope hint line for the open chatroom kind. A main chatroom keeps the existing hint. */
export function savedCommandScopeHint(
  scope: SavedCommandScope,
  isEphemeralChatroom: boolean
): string {
  return isEphemeralChatroom
    ? EPHEMERAL_SAVED_COMMAND_SCOPE_HINTS[scope]
    : SAVED_COMMAND_SCOPE_HINTS[scope];
}

export function formatSavedCommandPaletteLabel(name: string, scope: SavedCommandScope): string {
  return `Command: ${name} (${SAVED_COMMAND_SCOPE_SHORT_LABELS[scope]})`;
}

export function savedCommandScopeKeywords(scope: SavedCommandScope): string[] {
  return scope === 'user'
    ? ['user', 'global', 'personal', 'all chatrooms']
    : ['chatroom', 'local', 'room'];
}
