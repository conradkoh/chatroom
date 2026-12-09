import { describe, expect, test } from 'vitest';

import { appendVerifierGateGuidance, shouldIncludeVerifierGate } from './verifier-gate-guidance';
import { VERIFIER_REQUEST_RULE, VERIFIER_VERDICTS } from '../teams/verifier-handoff-templates';

/** Duo entry-point targets: a builder is advertised, so rework delegates. */
const TARGETS_WITH_VERIFIER = ['architect', 'verifier', 'builder', 'user'] as const;
/** Solo entry-point targets: no builder, so rework is done by the entry point. */
const SOLO_TARGETS_WITH_VERIFIER = ['architect', 'verifier', 'uiux-engineer', 'user'] as const;
const TARGETS_WITHOUT_VERIFIER = ['architect', 'builder', 'user'] as const;

describe('shouldIncludeVerifierGate', () => {
  test('includes the gate for an entry-point role with verifier advertised', () => {
    expect(
      shouldIncludeVerifierGate({
        isEntryPoint: true,
        availableHandoffTargets: TARGETS_WITH_VERIFIER,
      })
    ).toBe(true);
  });

  test('excludes the gate for a non-entry-point role', () => {
    expect(
      shouldIncludeVerifierGate({
        isEntryPoint: false,
        availableHandoffTargets: TARGETS_WITH_VERIFIER,
      })
    ).toBe(false);
  });

  test('excludes the gate when verifier is not an advertised target', () => {
    expect(
      shouldIncludeVerifierGate({
        isEntryPoint: true,
        availableHandoffTargets: TARGETS_WITHOUT_VERIFIER,
      })
    ).toBe(false);
  });

  test('matches the verifier target case-insensitively', () => {
    expect(
      shouldIncludeVerifierGate({
        isEntryPoint: true,
        availableHandoffTargets: ['Verifier'],
      })
    ).toBe(true);
  });

  test('matches a padded verifier target', () => {
    expect(
      shouldIncludeVerifierGate({
        isEntryPoint: true,
        availableHandoffTargets: [' Verifier '],
      })
    ).toBe(true);
  });

  test('includes the gate for a solo entry point with verifier advertised', () => {
    expect(
      shouldIncludeVerifierGate({
        isEntryPoint: true,
        availableHandoffTargets: SOLO_TARGETS_WITH_VERIFIER,
      })
    ).toBe(true);
  });

  test('excludes the gate for a solo entry point without a verifier target', () => {
    expect(
      shouldIncludeVerifierGate({
        isEntryPoint: true,
        availableHandoffTargets: ['architect', 'uiux-engineer', 'user'],
      })
    ).toBe(false);
  });
});

describe('appendVerifierGateGuidance', () => {
  function renderGate(reworkRole: string | null | undefined = 'builder'): string {
    const lines: string[] = ['existing line'];
    appendVerifierGateGuidance(lines, { reworkRole: reworkRole ?? null, cli: 'chatroom' });
    return lines.join('\n');
  }

  test('renders the gate block wrapping its sections', () => {
    const output = renderGate();

    expect(output).toContain('<verifier-gate>');
    expect(output).toContain('</verifier-gate>');
    expect(output).toContain('## Verifier Gate');
    expect(output).toContain('The verifier is mainly for the coding work.');
    expect(output).toContain('Requested test runs');
    // The leading blank line keeps the block visually separated from neighbours.
    expect(output.startsWith('existing line\n\n<verifier-gate>')).toBe(true);
  });

  test('states the file-change rule and the no-file skip', () => {
    const output = renderGate();

    expect(output).toContain('The verifier is mainly for the coding work.');
    expect(output).toContain(VERIFIER_REQUEST_RULE);
    expect(output).toContain("whether the user's request was achieved");
    expect(output).not.toContain('last message was achieved');
    expect(output).toContain('not required (no file changes)');
    expect(output).not.toContain('conversation only');
    expect(output).not.toContain('This does not apply to Chat mode');
  });

  test('names every verdict token from VERIFIER_VERDICTS', () => {
    const output = renderGate();

    for (const verdict of VERIFIER_VERDICTS) {
      expect(output).toContain(`\`${verdict}\``);
    }
  });

  test('states the round cap', () => {
    const output = renderGate();

    expect(output).toContain('Maximum 2 verification rounds per user message');
    expect(output).toContain('After round 2, deliver');
  });

  test('step 2 tells the planner to report the verifier verdict concisely', () => {
    const output = renderGate();

    expect(output).toContain(
      '`ACHIEVED`: first run any `pending after verdict:` step your request listed'
    );
    expect(output).toContain('Then deliver to `user` with the concise reply.');
    expect(output).toContain('Add one line: `Verifier review: ACHIEVED (<verdict message id>)`.');
    expect(output).toContain('Verifier review: ACHIEVED (<verdict message id>)');
    expect(output).toContain('the verifier request command');
    expect(output).not.toContain(['In code', 'modes'].join(' '));
    expect(output).not.toContain(['In', '`chat`', 'mode'].join(' '));
  });

  test('states the stale-verdict rule', () => {
    expect(renderGate()).toContain(
      "Ignore a verdict whose user message id is not the user's current last message"
    );
  });

  test.each([undefined, 'builder', 'specifier', null])(
    'step 1 asks for the log message ids of every message carrying the claimed work (rework role: %s)',
    (reworkRole) => {
      const output = renderGate(reworkRole);

      expect(output).toContain(
        'the log message ids. The log message ids cover every message carrying the claimed work'
      );
      expect(output).not.toContain('## Coding standards audit');
      expect(output).not.toMatch(/context id|chatroom context|context read/i);
    }
  );

  test('step 1 sends the request first and leaves finish-first to the shared bookkeeping rule', () => {
    const output = renderGate();

    expect(output).toContain(
      '1. Send the request with the `verifier` template in `<handoff-templates>` (round 1). Finish every other user-required step first'
    );
    expect(output).not.toContain('Finish the user-required steps');
  });

  test('does not request the verifier on any handoff except the final one to user', () => {
    const output = renderGate();

    expect(output).toContain(
      'Do not request it on any handoff to a role other than the final handoff to `user`.'
    );
    expect(output).not.toContain('handing off to builder/architect');
  });

  test('states the pending-step rule exactly once, before item 2', () => {
    const output = renderGate();
    const rule =
      'If you deliver without `ACHIEVED`, do not run a `pending after verdict:` step that depends on verified work (the backlog `mark-for-review` example). List each as unresolved / action required.';

    expect(output.split(rule)).toHaveLength(2);
    expect(output.indexOf(rule)).toBeLessThan(output.indexOf('\n2. '));
    expect(output.indexOf(rule)).toBeGreaterThan(output.indexOf('\n1. '));
  });

  test('states the UNAVAILABLE delivery rule', () => {
    expect(renderGate()).toContain('Verifier review: UNAVAILABLE (<reason>)');
  });

  test('delegates rework to the builder when a builder is advertised', () => {
    const output = renderGate('builder');

    expect(output).toContain('delegate to `builder`, then request round 2');
    expect(output).not.toContain('do it yourself');
    expect(output).toContain('get the missing evidence from `builder` once');
  });

  test('does the rework and evidence gathering itself when no rework role is advertised', () => {
    const output = renderGate(null);

    expect(output).toContain('do it yourself, then request round 2');
    expect(output).not.toContain('delegate to `builder`');
    expect(output).toContain('gather the missing evidence yourself once');
    expect(output).not.toContain('from `builder`');
  });

  test('delegates rework to the specifier when the specifier is the advertised rework role', () => {
    const output = renderGate('specifier');

    expect(output).toContain('delegate to `specifier`, then request round 2');
    expect(output).toContain('get the missing evidence from `specifier` once');
    expect(output).not.toContain('do it yourself');
  });
});
