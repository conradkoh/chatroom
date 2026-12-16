import { describe, expect, test } from 'vitest';

import { getReviewerGuidance } from './reviewer';

const GUIDANCE = getReviewerGuidance({
  nativeIntegration: false,
  recipientRole: 'planner',
  cli: 'chatroom',
});

describe('reviewer guidance snapshots', () => {
  test.each([
    ['CLI planner', { nativeIntegration: false, recipientRole: 'planner', cli: 'chatroom' }],
    ['native planner', { nativeIntegration: true, recipientRole: 'planner', cli: 'chatroom' }],
  ] as const)('%s renders the complete operating model', (_variant, params) => {
    const guidance = getReviewerGuidance(params);

    expect(guidance).toMatchSnapshot();
  });

  test('is advisory, answers both request kinds, and hands off to the concrete recipient', () => {
    const guidance = getReviewerGuidance({
      nativeIntegration: false,
      recipientRole: 'Planner',
      cli: 'chatroom',
    });

    expect(guidance).toContain('## Reviewer Operating Model');
    expect(guidance).toContain('### Review request');
    expect(guidance).toContain('### Verification request');
    expect(guidance).toContain(
      'Read `## Request kind` in the injected request. The kind is `review` or `verification`.'
    );
    expect(guidance).toContain('advisory and read-only');
    expect(guidance).toContain('You never build, lint, or edit files.');
    expect(guidance).toContain(
      'Run only the tests the user explicitly asked for in a verification request.'
    );
    expect(guidance).toContain('--role="reviewer" --next-role="planner"');
    expect(guidance).not.toContain('{ENTRY_POINT_ROLE}');
    expect(guidance).not.toContain('{SESSION_CONTINUITY}');
    expect(guidance).not.toContain('verifier');
    expect(guidance).not.toMatch(/context id|chatroom context|context read|context goal/i);
    expect(guidance).not.toContain("whether the user's last message was achieved");
  });

  test('audits authentication and authorization for backend endpoints', () => {
    expect(GUIDANCE).toContain('Audit authentication and authorization for every backend endpoint');
    expect(GUIDANCE).toContain('**Authorization:**');
    expect(GUIDANCE).toContain('`defect` axis issue');
  });

  test('assesses readability and comment quality in every review', () => {
    expect(GUIDANCE).toContain('Assess readability and comment quality in every review');
    expect(GUIDANCE).toContain('`standards` axis');
    expect(GUIDANCE).toContain('regardless of the stated focus');
  });

  test('carries the concise user reply template and deliverable expectations', () => {
    expect(GUIDANCE).toContain('## The Coding Standards Audit Template');
    expect(GUIDANCE).toContain('Instructions (not part of the message): write a concise reply');
    expect(GUIDANCE).toContain('## Decisions');
    expect(GUIDANCE).toContain('## Risks');
    expect(GUIDANCE).toContain('concise response the user should see');
    expect(GUIDANCE).toContain('4a. User expectations');
    expect(GUIDANCE).toContain('Code Change Verification');
    expect(GUIDANCE).not.toContain('I confirm that I read the current chatroom task context');
  });

  test('verification request reads the round, deliverable type, and log message ids', () => {
    expect(GUIDANCE).toContain('Log message ids');
    expect(GUIDANCE).toContain(
      'user message id, and Log message ids. It also lists requested test runs'
    );
  });

  test('names the session recovery, the no-marker gap and the range read', () => {
    expect(GUIDANCE).toContain('messages sessions');
    expect(GUIDANCE).toContain('the session that contains the message');
    expect(GUIDANCE).toContain(
      'download the latest session with `chatroom messages download --chatroom-id="<chatroom-id>" --role="reviewer"`'
    );
    expect(GUIDANCE).toContain(
      'download the previous session named in the list with `chatroom messages download --chatroom-id="<chatroom-id>" --role="reviewer" --session-id="<session-id>"`'
    );
    expect(GUIDANCE).toContain('the message is before the first New Session marker');
    expect(GUIDANCE).toContain('no New Session marker exists');
    expect(GUIDANCE).toContain('Name the session id');
    expect(GUIDANCE).toContain('Do not mark a requirement');
    expect(GUIDANCE).toContain('outside the latest session');
    expect(GUIDANCE).not.toContain('marker: none');
    expect(GUIDANCE).not.toContain('first page');
    expect(GUIDANCE).not.toContain('messages pages');
    expect(GUIDANCE).not.toContain('--page-id');
    expect(GUIDANCE).not.toContain('download again from that id');
    expect(GUIDANCE).toContain('download the previous sessions until you find it');
    expect(GUIDANCE).not.toContain('report the mismatch');
  });

  test('step 4a keys expectations on deliverable type without a mode branch', () => {
    expect(GUIDANCE).toContain(
      'Apply the expectations for each deliverable type that the request names'
    );
    expect(GUIDANCE).toContain('4b. Coding standards audit.');
    expect(GUIDANCE).toContain(
      'Publish one `coding-standards-audit` document per verification round'
    );
    expect(GUIDANCE).not.toContain('A revised audit needs a fresh citation');
    expect(GUIDANCE).toContain('`code`: each requirement');
    expect(GUIDANCE).not.toContain(['##', 'Mode'].join(' '));
    expect(GUIDANCE).not.toContain('Chat mode comes first');
  });
});
