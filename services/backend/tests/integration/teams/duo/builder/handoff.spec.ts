/**
 * Duo Team — Builder Handoff Output
 *
 * Verifies the output shown after a successful handoff command for the
 * builder role in a Duo team. Tests `generateHandoffOutput` which
 * produces the confirmation and get-next-task reminder after `chatroom handoff`.
 *
 * In duo team, builder hands off to planner only, never to user.
 *
 * Uses inline snapshots for human-reviewable regression detection.
 */

import { describe, expect, test } from 'vitest';

import { generateHandoffOutput } from '../../../../../prompts/generator';

const BASE_PARAMS = {
  role: 'builder',
  chatroomId: 'test-chatroom-id',
  convexUrl: 'http://127.0.0.1:3210',
};

describe('Duo Team > Builder > Handoff Output', () => {
  test('handoff to planner', () => {
    const output = generateHandoffOutput({
      ...BASE_PARAMS,
      nextRole: 'planner',
    });

    expect(output).toBeDefined();
    expect(output).toContain('handed off to planner');
    expect(output).toContain('get-next-task');

    expect(output).toMatchInlineSnapshot(`
      "✅ Chatroom task completed and handed off to planner

      ✅ Chatroom task complete (handoff sent).
      **Handoff complete. When the harness does not support native integration: run \`get-next-task\` in the foreground now; it blocks until the next chatroom task is ready.**
      After a successful handoff, do not run \`handoff\` or \`notify-user\` again for this task.
      When you are waiting for \`planner\`'s handback: do not poll \`messages download\`; your blocking \`get-next-task\` returns it.
      When you need the history of how this task was done: run \`messages sessions\`, then download the session with \`messages download --session-id=<session-id>\`.

      \`CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom get-next-task --chatroom-id="test-chatroom-id" --role="builder"\`"
    `);
  });
});
