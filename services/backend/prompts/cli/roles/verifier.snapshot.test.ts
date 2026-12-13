import { describe, expect, test } from 'vitest';

import { getVerifierGuidance } from './verifier';

describe('verifier guidance snapshots', () => {
  test.each([
    [
      'CLI planner',
      {
        nativeIntegration: false,
        recipientRole: 'planner',
        cli: 'chatroom',
      },
    ],
    [
      'native planner',
      {
        nativeIntegration: true,
        recipientRole: 'planner',
        cli: 'chatroom',
      },
    ],
  ] as const)('%s renders the complete operating model', (_variant, params) => {
    const guidance = getVerifierGuidance(params);

    expect(guidance).toMatchSnapshot();
  });

  test('is advisory and hands off to the concrete recipient', () => {
    const guidance = getVerifierGuidance({
      nativeIntegration: false,
      recipientRole: 'Planner',
      cli: 'chatroom',
    });

    expect(guidance).toContain('main job is to check the coding work');
    expect(guidance).toContain('whether the change is correct');
    expect(guidance).toContain('judged from chatroom logs');
    expect(guidance).toContain('advisory and read-only');
    expect(guidance).toContain(
      'When the user asks you to verify a no-file deliverable, check whether it meets the requirement.'
    );
    expect(guidance).toContain(
      'you do not produce or change the deliverable yourself, run builds or linters'
    );
    expect(guidance).toContain('Run no test the user did not ask for');
    expect(guidance).not.toMatch(/context id|chatroom context|context read|context goal/i);
    expect(guidance).toContain('Log message ids');
    expect(guidance).toContain(
      'user message id, and Log message ids. It also lists requested test runs'
    );
    expect(guidance).toContain('--role="verifier" --next-role="planner"');
    expect(guidance).not.toContain('{ENTRY_POINT_ROLE}');
    expect(guidance).not.toContain('{SESSION_CONTINUITY}');
    expect(guidance).not.toContain("whether the user's last message was achieved");
  });

  test('carries the concise user reply template and deliverable expectations', () => {
    const guidance = getVerifierGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expect(guidance).toContain('## The Coding Standards Audit Template');
    expect(guidance).toContain('Instructions (not part of the message): write a concise reply');
    expect(guidance).toContain('## Decisions');
    expect(guidance).toContain('## Risks');
    expect(guidance).toContain('concise response the user should see');
    expect(guidance).toContain('4a. User expectations');
    expect(guidance).toContain('Code Change Verification');
    expect(guidance).not.toContain('I confirm that I read the current chatroom task context');
  });

  test('names the session recovery, the no-marker gap and the range read', () => {
    const guidance = getVerifierGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expect(guidance).toContain('messages sessions');
    expect(guidance).toContain('the session that contains the message');
    expect(guidance).toContain(
      'download the latest session with `chatroom messages download --chatroom-id="<chatroom-id>" --role="verifier"`'
    );
    expect(guidance).toContain(
      'download the previous session named in the list with `chatroom messages download --chatroom-id="<chatroom-id>" --role="verifier" --session-id="<session-id>"`'
    );
    expect(guidance).toContain('the message is before the first New Session marker');
    expect(guidance).toContain('no New Session marker exists');
    expect(guidance).toContain('Name the session id');
    expect(guidance).toContain('Do not mark a requirement');
    expect(guidance).toContain('outside the latest session');
    expect(guidance).not.toContain('marker: none');
    expect(guidance).not.toContain('first page');
    expect(guidance).not.toContain('messages pages');
    expect(guidance).not.toContain('--page-id');
    expect(guidance).not.toContain('download again from that id');
    expect(guidance).toContain('download the previous sessions until you find it');
    expect(guidance).not.toContain('report the mismatch');
  });

  test('step 4a keys expectations on deliverable type without a mode branch', () => {
    const guidance = getVerifierGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expect(guidance).toContain(
      'Apply the expectations for each deliverable type that the request names'
    );
    expect(guidance).toContain('4b. Coding standards audit.');
    expect(guidance).toContain(
      'Publish one `coding-standards-audit` document per verification round'
    );
    expect(guidance).not.toContain('A revised audit needs a fresh citation');
    expect(guidance).toContain('`code`: each requirement');
    expect(guidance).not.toContain(['##', 'Mode'].join(' '));
    expect(guidance).not.toContain('Chat mode comes first');
  });
});
