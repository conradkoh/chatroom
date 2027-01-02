/**
 * Chatroom id line tests.
 *
 * One labelled line names the chatroom a prompt works in, once per prompt
 * shape. The line sits in the role guidance section and in task delivery.
 */

import { describe, expect, test } from 'vitest';

import { getChatroomIdLine } from './chatroom-id-line';
import { WRITING_STANDARD } from './writing-standard';
import { generateFullCliOutput } from '../cli/get-next-task/fullOutput';
import { composeSystemPrompt } from '../generator';
import { composeNativeSystemPrompt } from '../native/system-prompt';
import { generateNativeTaskDeliveryOutput } from '../native/task-delivery';
import { composeRoleGuidance } from '../role-guidance';

const CHATROOM_ID = 'abc123';
const LINE = '**Chatroom ID:** `abc123`';
const CONVEX_URL = 'http://127.0.0.1:3210';

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function systemPromptInput(agentHarness?: 'claude-sdk') {
  return {
    chatroomId: CHATROOM_ID,
    role: 'builder',
    teamId: 'duo',
    teamName: 'Duo Team',
    teamRoles: ['planner', 'builder'],
    teamEntryPoint: 'planner',
    convexUrl: CONVEX_URL,
    agentType: 'unset' as const,
    agentHarness,
  };
}

function deliveryParams() {
  return {
    chatroomId: CHATROOM_ID,
    role: 'builder',
    convexUrl: CONVEX_URL,
    cli: 'chatroom',
    teamId: 'duo',
    task: { _id: 'task-1', content: 'Do the work' },
    message: { _id: 'message-1', senderRole: 'planner', content: 'Do the work' },
    isEntryPoint: false,
    availableHandoffTargets: ['planner', 'user'],
  };
}

describe('getChatroomIdLine', () => {
  test('renders one labelled line for a non-empty id', () => {
    expect(getChatroomIdLine('abc123')).toBe(LINE);
  });

  test('renders no line for an empty id', () => {
    expect(getChatroomIdLine('')).toBe('');
  });
});

describe('chatroom id line in every prompt shape', () => {
  test('renders once in the CLI system prompt', () => {
    const prompt = composeSystemPrompt(systemPromptInput());
    expect(countOccurrences(prompt, LINE)).toBe(1);
  });

  test('renders once in the native system prompt', () => {
    const prompt = composeNativeSystemPrompt(systemPromptInput('claude-sdk'));
    expect(countOccurrences(prompt, LINE)).toBe(1);
  });

  test('renders once in the CLI loop prompt after the task and before next steps', () => {
    const output = generateFullCliOutput(deliveryParams());
    expect(countOccurrences(output, LINE)).toBe(1);
    const lineIndex = output.indexOf(LINE);
    expect(lineIndex).toBeGreaterThan(output.indexOf('</task>'));
    expect(lineIndex).toBeLessThan(output.indexOf('<next-steps>'));
  });

  test('renders once in the native loop prompt after the task intake and before next steps', () => {
    const output = generateNativeTaskDeliveryOutput(deliveryParams());
    expect(countOccurrences(output, LINE)).toBe(1);
    const lineIndex = output.indexOf(LINE);
    expect(lineIndex).toBeGreaterThan(output.indexOf('</task-intake>'));
    expect(lineIndex).toBeLessThan(output.indexOf('<next-steps>'));
  });

  test('renders in role guidance after the writing standard', () => {
    const guidance = composeRoleGuidance(systemPromptInput());
    expect(guidance.startsWith('## Writing standard')).toBe(true);
    expect(countOccurrences(guidance, LINE)).toBe(1);
    const afterStandard = guidance.indexOf(WRITING_STANDARD) + WRITING_STANDARD.length;
    expect(guidance.slice(afterStandard).startsWith(`\n\n${LINE}\n\n`)).toBe(true);
  });
});
