/**
 * Snapshot tests for task delivery attachment rendering.
 *
 * Auditable fixtures for primary delivery: backlog and snippet attachments
 * must appear in <attachments> XML alongside task content without task read.
 */

import { describe, expect, test } from 'vitest';

import { generateFullCliOutput } from '../../../prompts/cli/get-next-task/fullOutput';

const CHATROOM_ID = 'snapshot-chatroom-id';
const ROLE = 'builder';

function extractTaskEnvelope(output: string): string {
  const start = output.indexOf('<task');
  const end = output.indexOf('</task>');
  if (start === -1 || end === -1) {
    throw new Error('Expected <task> envelope in output');
  }
  return output.slice(start, end + '</task>'.length);
}

const BASE_PARAMS = {
  chatroomId: CHATROOM_ID,
  role: ROLE,
  convexUrl: 'http://127.0.0.1:3210',
  task: {
    _id: 'task-snapshot-001',
    content: 'Can you work on this item',
  },
  message: {
    _id: 'msg-snapshot-001',
    senderRole: 'user',
    content: 'Can you work on this item',
  },
  isEntryPoint: false,
  availableHandoffTargets: ['planner'],
};

describe('task delivery attachment snapshots — CLI', () => {
  test('backlog attachment in primary delivery task envelope', () => {
    const output = generateFullCliOutput({
      ...BASE_PARAMS,
      nativeIntegration: false,
      sourceAttachments: {
        attachedBacklogItems: [
          {
            _id: 'backlog-item-snapshot-001',
            status: 'backlog',
            content: 'Refactor: extract shared auth helpers into a utility module',
          },
        ],
      },
    });

    expect(extractTaskEnvelope(output)).toMatchInlineSnapshot(`
      "<task task-id="task-snapshot-001" origin-message-id="msg-snapshot-001" sender="user" new-session="false">

      <attachments>
        <attachment type="backlog" backlog-item-id="backlog-item-snapshot-001">
          <content>Refactor: extract shared auth helpers into a utility module</content>
          <hint>Work on this item.</hint>
          <interactions>
            <interaction type="command">Once this task is complete (implemented, verified end-to-end, PR raised for user review), run: chatroom backlog mark-for-review --chatroom-id="snapshot-chatroom-id" --role="builder" --backlog-item-id=backlog-item-snapshot-001 — this moves the task to pending review. Do not use complete.</interaction>
            <interaction type="command">For any other backlog action, activate the backlog skill for the full command reference and lifecycle rules: chatroom skill activate backlog --chatroom-id="snapshot-chatroom-id" --role="builder"</interaction>
          </interactions>
        </attachment>
      </attachments>
      <message sender="user" message-id="msg-snapshot-001">
      <message-content>
      Can you work on this item
      </message-content>
      </message>
      <intake-note>
      Begin working from the task content above. The daemon detects harness output (stdout tokens) and marks the task \`in_progress\` automatically — **do not run \`task read\`** unless you need backlog items not shown in the delivery.
      </intake-note>
      </task>"
    `);
  });

  test('task attachment in primary delivery task envelope', () => {
    const output = generateFullCliOutput({
      ...BASE_PARAMS,
      nativeIntegration: false,
      sourceAttachments: {
        attachedTasks: [
          {
            _id: 'attached-task-snapshot-001',
            status: 'backlog',
            content: 'Prior task: implement OAuth callback handler',
          },
        ],
      },
    });

    expect(extractTaskEnvelope(output)).toMatchInlineSnapshot(`
      "<task task-id="task-snapshot-001" origin-message-id="msg-snapshot-001" sender="user" new-session="false">

      <attachments>
        <attachment type="task" task-id="attached-task-snapshot-001">
          <content>Prior task: implement OAuth callback handler</content>
          <hint>Referenced task attached by user.</hint>
        </attachment>
      </attachments>
      <message sender="user" message-id="msg-snapshot-001">
      <message-content>
      Can you work on this item
      </message-content>
      </message>
      <intake-note>
      Begin working from the task content above. The daemon detects harness output (stdout tokens) and marks the task \`in_progress\` automatically — **do not run \`task read\`** unless you need backlog items not shown in the delivery.
      </intake-note>
      </task>"
    `);
  });

  test('backlog and snippet attachments in same task envelope', () => {
    const output = generateFullCliOutput({
      ...BASE_PARAMS,
      nativeIntegration: false,
      sourceAttachments: {
        attachedBacklogItems: [
          {
            _id: 'backlog-item-snapshot-002',
            status: 'backlog',
            content: 'Add login page',
          },
        ],
        attachedSnippets: [
          {
            reference: 'attachment-reference-001',
            fileSource: './src/auth.ts',
            selectedContent: 'export function login() {}',
          },
        ],
      },
    });

    expect(extractTaskEnvelope(output)).toMatchInlineSnapshot(`
      "<task task-id="task-snapshot-001" origin-message-id="msg-snapshot-001" sender="user" new-session="false">

      <attachments>
        <attachment type="backlog" backlog-item-id="backlog-item-snapshot-002">
          <content>Add login page</content>
          <hint>Work on this item.</hint>
          <interactions>
            <interaction type="command">Once this task is complete (implemented, verified end-to-end, PR raised for user review), run: chatroom backlog mark-for-review --chatroom-id="snapshot-chatroom-id" --role="builder" --backlog-item-id=backlog-item-snapshot-002 — this moves the task to pending review. Do not use complete.</interaction>
            <interaction type="command">For any other backlog action, activate the backlog skill for the full command reference and lifecycle rules: chatroom skill activate backlog --chatroom-id="snapshot-chatroom-id" --role="builder"</interaction>
          </interactions>
        </attachment>
        <attachment type="snippet" reference="attachment-reference-001">
        <snippet file-source="./src/auth.ts">
          <user-selected-content>
      export function login() {}
          </user-selected-content>
        </snippet>
        </attachment>
      </attachments>
      <message sender="user" message-id="msg-snapshot-001">
      <message-content>
      Can you work on this item
      </message-content>
      </message>
      <intake-note>
      Begin working from the task content above. The daemon detects harness output (stdout tokens) and marks the task \`in_progress\` automatically — **do not run \`task read\`** unless you need backlog items not shown in the delivery.
      </intake-note>
      </task>"
    `);
  });
});

describe('task delivery attachment snapshots — native', () => {
  test('backlog attachment in native task envelope', () => {
    const output = generateFullCliOutput({
      ...BASE_PARAMS,
      teamId: 'duo',
      nativeIntegration: true,
      sourceAttachments: {
        attachedBacklogItems: [
          {
            _id: 'backlog-item-snapshot-003',
            status: 'backlog',
            content: 'Refactor: extract shared auth helpers into a utility module',
          },
        ],
      },
    });

    expect(extractTaskEnvelope(output)).toMatchInlineSnapshot(`
      "<task task-id="task-snapshot-001" origin-message-id="msg-snapshot-001" sender="user" new-session="false">

      <attachments>
        <attachment type="backlog" backlog-item-id="backlog-item-snapshot-003">
          <content>Refactor: extract shared auth helpers into a utility module</content>
          <hint>Work on this item.</hint>
          <interactions>
            <interaction type="command">Once this task is complete (implemented, verified end-to-end, PR raised for user review), run: chatroom backlog mark-for-review --chatroom-id="snapshot-chatroom-id" --role="builder" --backlog-item-id=backlog-item-snapshot-003 — this moves the task to pending review. Do not use complete.</interaction>
            <interaction type="command">For any other backlog action, activate the backlog skill for the full command reference and lifecycle rules: chatroom skill activate backlog --chatroom-id="snapshot-chatroom-id" --role="builder"</interaction>
          </interactions>
        </attachment>
      </attachments>
      <message sender="user" message-id="msg-snapshot-001">
      <message-content>
      Can you work on this item
      </message-content>
      </message>
      </task>"
    `);
  });
});

test('CLI and native task envelopes share message session metadata', () => {
  const outputs = [false, true].map((nativeIntegration) =>
    extractTaskEnvelope(
      generateFullCliOutput({
        ...BASE_PARAMS,
        nativeIntegration,
        sourceAttachments: {
          attachedMessages: [
            { _id: 'old', content: 'Earlier', senderRole: 'prime', sessionId: 'old-marker' },
          ],
        },
      })
    )
  );
  const attachments = outputs.map((output) =>
    output.slice(
      output.indexOf('<attachments>'),
      output.indexOf('</attachments>') + '</attachments>'.length
    )
  );
  expect(attachments[0]).toBe(attachments[1]);
  expect(attachments[0]).toMatchInlineSnapshot(`
"<attachments>
  <attachment type="message" message-id="old" session-id="old-marker">
    <sender-role>prime</sender-role>
    <content>Earlier</content>
    <hint>Download every timeline message in this conversation session.</hint>
    <interactions>
      <interaction type="command">chatroom messages download-complete --chatroom-id="snapshot-chatroom-id" --role="builder" --session-id="old-marker"</interaction>
    </interactions>
  </attachment>
</attachments>"
`);
});
