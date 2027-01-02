/**
 * Commands reference tests — the ephemeral-only completion block.
 *
 * A main chatroom prompt never advertises `chatroom complete`; an ephemeral
 * chatroom prompt carries the command and the shape-specific after-effect.
 */

import { describe, expect, test } from 'vitest';

import { composeSystemPrompt } from '../generator';
import {
  getCommandsReferenceSection,
  getNativeCommandsReferenceSection,
  type CommandsReferenceParams,
} from './commands-reference';
import type { ChatroomType } from '../../src/domain/entities/chatroom';

const COMPLETION_HEADING = '**Mark the current ephemeral chatroom complete:**';
const COMPLETION_COMMAND = 'chatroom complete --chatroom-id="room-1" --role="builder"';
const SHARED_SENTENCE =
  'This command completes the chatroom and stops its agents. Stop the session after a successful completion.';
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

  test('places the completion block after the get-next-task loop and before the reference list', () => {
    const content = getCommandsReferenceSection(params('ephemeral')).content;
    const completionIndex = content.indexOf(COMPLETION_HEADING);

    expect(completionIndex).toBeGreaterThan(content.indexOf('**Continue receiving messages'));
    expect(completionIndex).toBeLessThan(content.indexOf('### Reference commands'));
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

describe('composed system prompts', () => {
  function input(chatroomType: ChatroomType, agentHarness?: 'claude-sdk') {
    return {
      chatroomId: 'room-1',
      role: 'builder',
      teamId: 'duo',
      teamName: 'Duo Team',
      teamRoles: ['planner', 'builder'],
      teamEntryPoint: 'planner',
      convexUrl: 'http://127.0.0.1:3210',
      agentType: 'custom' as const,
      chatroomType,
      agentHarness,
    };
  }

  test('ephemeral CLI system prompt carries the CLI after-effect', () => {
    const prompt = composeSystemPrompt(input('ephemeral'));

    expect(prompt).toContain(COMPLETION_HEADING);
    expect(prompt).toContain(COMPLETION_COMMAND);
    expect(prompt).toContain(CLI_AFTER_EFFECT);
  });

  test('ephemeral native system prompt carries the native after-effect and no get-next-task', () => {
    const prompt = composeSystemPrompt(input('ephemeral', 'claude-sdk'));

    expect(prompt).toContain(COMPLETION_HEADING);
    expect(prompt).toContain(COMPLETION_COMMAND);
    expect(prompt).toContain(SHARED_SENTENCE);
    expect(prompt).toContain(NATIVE_AFTER_EFFECT);
    expect(prompt).not.toContain('get-next-task');
  });

  test('main system prompts carry no completion block in either shape', () => {
    for (const harness of [undefined, 'claude-sdk'] as const) {
      const prompt = composeSystemPrompt(input('main', harness));

      for (const text of MAIN_FORBIDDEN) expect(prompt).not.toContain(text);
    }
  });
});
