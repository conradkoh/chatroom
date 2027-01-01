/**
 * Commands reference tests — the ephemeral-only completion block.
 *
 * A main chatroom prompt never advertises `chatroom complete`; an ephemeral
 * chatroom prompt carries the command and the shape-specific after-effect.
 */

import { describe, expect, test } from 'vitest';

import {
  getCommandsReferenceSection,
  getNativeCommandsReferenceSection,
  type CommandsReferenceParams,
} from './commands-reference';
import type { ChatroomType } from '../../src/domain/entities/chatroom';

const COMPLETION_HEADING = '**Mark the current ephemeral chatroom complete:**';
const COMPLETION_COMMAND = 'chatroom complete --chatroom-id="room-1" --role="builder"';
const SHARED_SENTENCE =
  'This command archives the chatroom and stops its agents. Stop the session after a successful completion.';
const CLI_AFTER_EFFECT =
  'Send no handoff. Run no further `get-next-task`. This is the one case that overrides the mandatory handoff and the `get-next-task` loop.';
const NATIVE_AFTER_EFFECT =
  'Send no handoff. This is the one case that overrides the mandatory handoff.';

const MAIN_FORBIDDEN = [
  COMPLETION_HEADING,
  'chatroom complete',
  'Stop the session after a successful completion',
  'overrides the mandatory handoff',
] as const;

function params(chatroomType?: ChatroomType): CommandsReferenceParams {
  return { chatroomId: 'room-1', role: 'builder', cli: 'chatroom', chatroomType };
}

describe('CLI commands reference', () => {
  test('renders the completion block and the CLI after-effect for an ephemeral chatroom', () => {
    const content = getCommandsReferenceSection(params('ephemeral')).content;

    expect(content).toContain(COMPLETION_HEADING);
    expect(content).toContain(COMPLETION_COMMAND);
    expect(content).toContain(SHARED_SENTENCE);
    expect(content).toContain(CLI_AFTER_EFFECT);
  });

  test.each(['main', undefined] as const)('omits the completion block for %s chatrooms', (type) => {
    const content = getCommandsReferenceSection(params(type)).content;

    for (const text of MAIN_FORBIDDEN) expect(content).not.toContain(text);
  });
});

describe('native commands reference', () => {
  test('renders the completion block and the native after-effect for an ephemeral chatroom', () => {
    const content = getNativeCommandsReferenceSection(params('ephemeral')).content;

    expect(content).toContain(COMPLETION_HEADING);
    expect(content).toContain(COMPLETION_COMMAND);
    expect(content).toContain(SHARED_SENTENCE);
    expect(content).toContain(NATIVE_AFTER_EFFECT);
    expect(content).not.toContain('get-next-task');
  });

  test.each(['main', undefined] as const)('omits the completion block for %s chatrooms', (type) => {
    const content = getNativeCommandsReferenceSection(params(type)).content;

    for (const text of MAIN_FORBIDDEN) expect(content).not.toContain(text);
  });
});
