/**
 * Duo Team — Builder Get-Next-Task Output
 *
 * Verifies the full CLI output delivered when the builder receives a task
 * via get-next-task. Tests the `generateFullCliOutput` function which is
 * the backend-generated template printed by the CLI.
 *
 * Uses inline snapshots for human-reviewable regression detection.
 */

import { describe, expect, test } from 'vitest';

import { generateFullCliOutput } from '../../../../../prompts/cli/get-next-task/fullOutput';

const BASE_PARAMS = {
  chatroomId: 'test-chatroom-id',
  role: 'builder',
  convexUrl: 'http://127.0.0.1:3210',
  commandSurface: 'main' as const,
  task: {
    _id: 'test-task-id',
    content: 'Implement the feature as described',
  },
  isEntryPoint: false,
  availableHandoffTargets: ['planner'],
};

describe('Duo Team > Builder > Get Next Task', () => {
  test('task from planner', () => {
    const output = generateFullCliOutput({
      ...BASE_PARAMS,
      message: {
        _id: 'test-message-id',
        senderRole: 'planner',
        content: 'Please implement dark mode for the settings page',
      },
    });

    expect(output).toBeDefined();
    expect(output).toContain('<task task-id=');
    expect(output).toContain('<next-steps>');
    // The real-command invocation is derived from the params, not passed in as text.
    expect(output).toContain('CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom handoff');
    // Non-entry point should NOT have context creation step
    expect(output).not.toContain('Set a new context per user message');
    expect(output).toContain('<handoffs>');
    expect(output).toContain('you MUST run the handoff command');
    expect(output).toContain('--next-role="planner"');
  });
});
