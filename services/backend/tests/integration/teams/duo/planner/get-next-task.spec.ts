/**
 * Duo Team — Planner Get-Next-Task Output
 *
 * Verifies the full CLI output delivered when the planner receives a task
 * via get-next-task. Tests the `generateFullCliOutput` function which is
 * the backend-generated template printed by the CLI.
 *
 * Uses inline snapshots for human-reviewable regression detection.
 */

import { describe, expect, test } from 'vitest';

import { generateFullCliOutput } from '../../../../../prompts/cli/get-next-task/fullOutput';

const BASE_PARAMS = {
  chatroomId: 'test-chatroom-id',
  role: 'planner',
  convexUrl: 'http://127.0.0.1:3210',
  commandSurface: 'main' as const,
  teamId: 'duo',
  task: {
    _id: 'test-task-id',
    content: 'Implement the feature as described',
  },
  isEntryPoint: true,
  availableHandoffTargets: ['builder', 'user'],
};

describe('Duo Team > Planner > Get Next Task', () => {
  test('task from user', () => {
    const output = generateFullCliOutput({
      ...BASE_PARAMS,
      message: {
        _id: 'test-message-id',
        senderRole: 'user',
        content: 'Please implement dark mode for the settings page',
      },
    });

    expect(output).toBeDefined();
    expect(output).toContain('<task task-id=');
    expect(output).toContain('<next-steps>');
    // The real-command invocation is derived from the params, not passed in as text.
    expect(output).toContain('CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom handoff');
    // User message should include inline task content and work-first next steps
    expect(output).toContain('Work on the task above');
    expect(output).toContain('Implement the feature as described');
    expect(output).not.toMatch(/task read --chatroom-id/i);
    expect(output).toContain('<handoff-templates>');
    expect(output).toContain('Delegation Brief');
    expect(output).toContain('### Handoff template `planner` → `user`');
    expect(output).toContain('<handoffs>');
    expect(output).toContain('you MUST run the handoff command');
    expect(output).toContain('--next-role="user"');
    expect(output).not.toContain('Do the work → follow PROCESS above');
    // Eagerly delivered report template (what changed + nested proofs + mermaid system design)
    expect(output).toContain('## What changed');
    expect(output).toContain('## Proof of Principles');
    expect(output).toContain('## Proof of Completion');
    expect(output).toContain('## System Design');
    expect(output).toContain('```mermaid');
  });

  test('treats configured ephemeral role as an ordinary handoff target', () => {
    const output = generateFullCliOutput({
      ...BASE_PARAMS,
      availableHandoffTargets: ['architect', 'uiux-engineer', 'builder', 'user'],
      message: {
        _id: 'test-message-id',
        senderRole: 'user',
        content: 'Please implement dark mode for the settings page',
      },
    });

    expect(output).not.toContain('<handoff-enhancer>');
    expect(output).not.toContain('<enhancer-input>');
    expect(output).toContain('**architect**');
    expect(output).toContain('**uiux-engineer**');
    expect(output).toContain('--next-role="user"');
  });

  test('does not derive prompt ceremony from a disabled compatibility flag', () => {
    const output = generateFullCliOutput({
      ...BASE_PARAMS,
      availableHandoffTargets: ['architect', 'uiux-engineer', 'builder', 'user'],
      message: {
        _id: 'test-message-id',
        senderRole: 'user',
        content: 'Please implement dark mode for the settings page',
      },
    });

    expect(output).not.toContain('<handoff-enhancer>');
    expect(output).not.toContain('<enhancer-input>');
    expect(output).toContain('**architect**');
    expect(output).toContain('**uiux-engineer**');
  });

  test('ordinary capability data does not add an enhancer-specific template', () => {
    const output = generateFullCliOutput({
      ...BASE_PARAMS,
      availableHandoffTargets: ['architect', 'uiux-engineer', 'builder', 'user'],
      message: {
        _id: 'test-message-id',
        senderRole: 'user',
        content: 'Please implement dark mode for the settings page',
      },
    });

    expect(output).not.toContain('<handoff-enhancer>');
    expect(output).not.toContain('<enhancer-input>');
    expect(output).toContain('**architect**');
    expect(output).toContain('**uiux-engineer**');
    expect(output).toContain('--next-role="user"');
    expect(output).toContain('### Handoff template `planner` → `builder`');
  });

  test('task from the compatibility role uses the standard sender handoff recommendation', () => {
    const output = generateFullCliOutput({
      ...BASE_PARAMS,
      availableHandoffTargets: ['architect', 'uiux-engineer', 'builder', 'user'],
      message: {
        _id: 'enhancer-message-id',
        senderRole: 'enhancer',
        content: '## Summary\nPlanning feedback',
      },
    });

    expect(output).not.toContain('<enhancer-input>');
    expect(output).not.toContain('<handoff-enhancer>');
    expect(output).toContain('--next-role="user"');
  });

  test('task from team member', () => {
    const output = generateFullCliOutput({
      ...BASE_PARAMS,
      message: {
        _id: 'test-message-id',
        senderRole: 'builder',
        content: 'Implementation complete. All tests pass.',
      },
    });

    expect(output).toBeDefined();
    expect(output).toContain('<task task-id=');
    expect(output).toContain('<next-steps>');
    expect(output).toContain('you MUST run the handoff command');
    expect(output).not.toContain('Classify →');
    expect(output).toContain('<handoffs>');
    // Phase Planning Loop should NOT appear for planner receiving a handoff (not a user message)
    expect(output).not.toContain('**Phase Planning Loop:**');
    expect(output).not.toContain(':Delegate ONE phase to builder;');
  });
});
