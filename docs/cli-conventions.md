# CLI Command Development Guidelines

This document outlines the conventions and patterns for developing CLI commands in the chatroom project.

## Command Structure

### File Organization

- Command implementations go in `packages/cli/src/commands/`
- Each command gets its own file (e.g., `document/write.ts`, `handoff.ts`)
- Commands are registered in `packages/cli/src/index.ts`

### Command Registration Pattern

```typescript
const commandGroup = program.command('group-name').description('Group description');

commandGroup
  .command('subcommand <requiredArg>')
  .description('Subcommand description')
  .requiredOption('--role <role>', 'Your role')
  .option('--optional <value>', 'Optional option')
  .action(async (requiredArg, options) => {
    await maybeRequireAuth();
    const { commandFunction } = await import('./commands/command-file.js');
    await commandFunction(requiredArg, options);
  });
```

## Runtime template resolution

The five template commands (`handoff view-template`, `handoff list-templates`, `document view-template`, `plan view-template`, and `grounding view-template`) call the backend first and print the latest text. `chatroom init` reads its integration section through the same contract and validates the `<chatroom>` tag pair before it writes. `chatroom get-next-task` reads its reminder and guidance through the same contract. Every path falls back to the bundled renderer when the backend is unreachable, older, or returns a malformed response. For the template commands, a backend `invalid` result prints the backend message and exits 1. `chatroom init` and `chatroom get-next-task` print one warning and use the bundled text instead of failing. `CHATROOM_TEMPLATE_SOURCE=bundled` forces the bundled path. The contract and the resolver live in `services/backend/prompts/cli/templates/contract.ts` and `packages/cli/src/infrastructure/templates/`.

## Option Ordering Convention

Order options in this sequence for consistency:

1. **Identity Options** (`--role`, `--session`)
2. **Primary Action Options** (`--classification`, `--next-role`)
3. **File Input Options** (`--message-file`, `--from-file`, `--description-file`)
4. **Multi-Value Options** (`--attach-file`, `--document-id`)
5. **Optional Metadata** (`--description`, `--title`)

### Example

```typescript
.option('--role <role>', 'Your role')                                    // Identity
.option('--classification <type>', 'Message classification')               // Primary action
.option('--message-file <path>', 'Path to message file')                 // File input
.option('--document-id <id>', 'Document id (repeatable)', collect, [])      // Multi-value
.option('--description <text>', 'Optional description')                   // Metadata
```

## Session selector flags

Commands that read conversation history share one selector vocabulary:
`--session-id`, `--before` and `--after`. A **conversation session** starts at a
New Session marker and runs to the instant before the next marker; its id is the
marker message's id.

The parsing and resolution live in
`packages/cli/src/commands/messages/session-selection.ts`. Do not re-implement the
flags in a command: reuse `parseSessionSelection`, `resolveSessionRange` and the
`SessionSelectionError` union, then format errors with
`formatSessionSelectionError`.

`--before` and `--after` take integers in `0..50`; other values fail with
`InvalidSessionSelection`. A `--session-id` that no longer resolves fails with
`SessionNotFound`; an id that is not a New Session marker fails with
`NotASessionStart`. A backend without the session queries fails with
`BackendWithoutSessions`; there is no page fallback.

Register the flags in
`packages/cli/src/commands/agent-command-surface/register-agent-commands.ts`:

```typescript
messagesCommand
  .command('sessions')
  .option(
    '--session-id <messageId>',
    'Session to centre the window on, by its New Session marker message id (default: latest session)'
  )
  .option(
    '--before <n>',
    'Also include n sessions before the selected session (default: 9, max 50)'
  )
  .option('--after <n>', 'Also include n sessions after the selected session (default: 0, max 50)');
```

Defaults are per command: `messages sessions` defaults `--before` to 9 (an index of
recent sessions). `messages download` has no span flags; it downloads exactly one
session. Keep the default visible in the option help text.

## Multi-Value Patterns

### Use Repeated Flags

For options that can accept multiple values, use repeated flags:

```typescript
.option('--document-id <id>', 'Document ID (can be used multiple times)', collectMultiValueOption, [])
```

### Usage Examples

```bash
# Correct
chatroom document read-many --chatroom-id=<id> --document-id=id1 --document-id=id2
chatroom handoff --chatroom-id=<id> --role=<role> --attach-file=./report.md

# Avoid positional arguments for multi-values
# Incorrect: chatroom document read-many --chatroom-id=<id> id1 id2
```

### Implementation

```typescript
// In command definition: the reducer lives in utils/multi-value-option.ts,
// import { collectMultiValueOption } from '../utils/multi-value-option.js';
.option('--document-id <id>', 'Document ID (can be used multiple times)', collectMultiValueOption, [])

// In handler
const documentIds = options.documentId ?? [];
```

## Error Formatting

### Use the Error Formatting Utility

Import and use the error formatting functions from `utils/error-formatting.ts`:

```typescript
import {
  formatError,
  formatValidationError,
  formatAuthError,
  formatChatroomIdError,
} from '../utils/error-formatting.js';
```

### Error Message Patterns

#### Basic Error

```typescript
formatError('Error message', ['Optional suggestion 1', 'Optional suggestion 2']);
```

#### Validation Error

```typescript
formatValidationError('field name', actualValue, expectedValue);
```

#### Authentication Error

```typescript
formatAuthError(currentUrl, otherUrls);
```

#### Chatroom ID Error

```typescript
formatChatroomIdError(chatroomId);
```

### Output Format

```
❌ Error message
💡 Suggestion 1
💡 Suggestion 2
```

## Authentication Pattern

Follow this pattern for all commands that require authentication:

```typescript
// Get session ID for authentication
const sessionId = getSessionId();
if (!sessionId) {
  formatAuthError();
  process.exit(1);
}

// Use sessionId in API calls
const result = await client.query(api.some.function, {
  sessionId,
  ...otherArgs,
});
```

## Chatroom ID Validation

Validate chatroom IDs consistently:

```typescript
// Validate chatroom ID format
if (
  !chatroomId ||
  typeof chatroomId !== 'string' ||
  chatroomId.length < 20 ||
  chatroomId.length > 40
) {
  formatChatroomIdError(chatroomId);
  process.exit(1);
}
```

## File Input Pattern

For commands that read files:

```typescript
// Read file content
let content: string;
try {
  content = readFileContent(options.fromFile, '--from-file');
} catch (err) {
  formatFileError('read for --from-file', options.fromFile, (err as Error).message);
  process.exit(1);
}

// Validate content is not empty
if (!content || content.trim().length === 0) {
  formatError('File is empty');
  process.exit(1);
}
```

## Help Text Style

### Description Format

- Use present tense: "Publish a document" not "Publishes a document"
- Be concise but informative
- Include examples when helpful

### Required Options

Mark required options clearly in descriptions:

```typescript
.requiredOption('--role <role>', 'Your role (e.g., builder, reviewer)')
```

### Optional Options

Show optional options in brackets or indicate they are optional:

```typescript
.option('--description <text>', 'Optional description of the document')
```

## Type Safety

### Import Types

```typescript
import { api } from '../api.js';
import type { Id } from '../api.js';
```

### Type Casting

Cast IDs when needed:

```typescript
chatroomId: chatroomId as Id<'chatroom_rooms'>;
documentId: documentId as Id<'chatroom_artifacts'>;
```

## Testing Guidelines

### Build Verification

Always ensure the CLI builds successfully:

```bash
pnpm --filter chatroom-cli build
```

### Command Help

Test help text:

```bash
chatroom <command> --help
chatroom <command-group> --help
```

### Error Scenarios

Test error cases:

- Invalid chatroom IDs
- Missing files
- Authentication failures
- Invalid option combinations

## Common Patterns

### Command Function Signature

```typescript
export async function commandName(
  requiredArg: string,
  options: {
    role: string;
    optionalArg?: string;
    // ... other options
  }
): Promise<void> {
  // Implementation
}
```

### Client Usage

```typescript
const client = await getConvexClient();
const result = await client.mutation(api.some.function, args);
```

## Breaking Changes

When making breaking changes:

1. Update this documentation
2. Add migration notes to release notes
3. Consider backward compatibility
4. Test thoroughly

## Examples

### Complete Command Example

```typescript
// packages/cli/src/commands/example.ts
import { api } from '../api.js';
import type { Id } from '../api.js';
import { getSessionId } from '../infrastructure/auth/storage.js';
import { getConvexClient } from '../infrastructure/convex/client.js';
import { formatError, formatAuthError, formatChatroomIdError } from '../utils/error-formatting.js';

export async function exampleCommand(
  chatroomId: string,
  options: {
    role: string;
    message: string;
  }
) {
  // Authentication
  const sessionId = getSessionId();
  if (!sessionId) {
    formatAuthError();
    process.exit(1);
  }

  // Validation
  if (
    !chatroomId ||
    typeof chatroomId !== 'string' ||
    chatroomId.length < 20 ||
    chatroomId.length > 40
  ) {
    formatChatroomIdError(chatroomId);
    process.exit(1);
  }

  // Implementation
  const client = await getConvexClient();
  try {
    const result = await client.mutation(api.some.function, {
      sessionId,
      chatroomId: chatroomId as Id<'chatroom_rooms'>,
      message: options.message,
    });

    console.log('✅ Success');
  } catch (error) {
    formatError('Failed to execute command', [String(error)]);
    process.exit(1);
  }
}
```

Following these guidelines ensures consistency across all CLI commands and provides a better user experience.
