/**
 * Duo Team — Planner Handoff Output
 *
 * Verifies the output shown after a successful handoff command for the
 * planner role in a Duo team. Tests `generateHandoffOutput` which
 * produces the confirmation and get-next-task reminder after `chatroom handoff`.
 *
 * Uses inline snapshots for human-reviewable regression detection.
 */

import { describe, expect, test } from 'vitest';

import { generateHandoffOutput } from '../../../../../prompts/generator';

const BASE_PARAMS = {
  role: 'planner',
  chatroomId: 'test-chatroom-id',
  convexUrl: 'http://127.0.0.1:3210',
};

describe('Duo Team > Planner > Handoff Output', () => {
  test('handoff to builder', () => {
    const output = generateHandoffOutput({
      ...BASE_PARAMS,
      nextRole: 'builder',
    });

    expect(output).toBeDefined();
    expect(output).toContain('handed off to builder');
    expect(output).toContain('get-next-task');

    expect(output).toMatchInlineSnapshot(`
      "✅ Chatroom task completed and handed off to builder

      ✅ Chatroom task complete (handoff sent).
      **Handoff complete. When the harness does not support native integration: run \`get-next-task\` in the foreground now; it blocks until the next chatroom task is ready.**
      After a successful handoff, do not run \`handoff\` or \`notify-user\` again for this task.
      When you are waiting for \`builder\`'s handback: do not poll \`messages download\`; your blocking \`get-next-task\` returns it.
      When you need the history of how this task was done: run \`messages sessions\`, then download the session with \`messages download --session-id=<session-id>\`.

      \`CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom get-next-task --chatroom-id="test-chatroom-id" --role="planner"\`"
    `);
  });

  test('handoff to user', () => {
    const output = generateHandoffOutput({
      ...BASE_PARAMS,
      nextRole: 'user',
    });

    expect(output).toBeDefined();
    expect(output).toContain('handed off to user');
    expect(output).toContain('get-next-task');

    expect(output).toMatchInlineSnapshot(`
      "✅ Chatroom task completed and handed off to user

      ✅ Chatroom task complete (handoff sent).
      **Handoff complete. When the harness does not support native integration: run \`get-next-task\` in the foreground now; it blocks until the next chatroom task is ready.**
      After a successful handoff, do not run \`handoff\` or \`notify-user\` again for this task.
      When the next task arrives: the user sends it, and your blocking \`get-next-task\` returns it.

      \`CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom get-next-task --chatroom-id="test-chatroom-id" --role="planner"\`"
    `);
  });
});
