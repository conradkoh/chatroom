import { describe, expect, test } from 'vitest';

import { VERIFIER_DELIVERABLE_TYPES, VERIFIER_REQUEST_RULE } from './verifier-handoff-templates';
import {
  listHandoffTemplatePairs,
  renderHandoffTemplate,
  type HandoffTemplatePair,
} from '../cli/handoff-templates';
import { getVerifierGuidance } from '../cli/roles/verifier';
import { appendVerifierGateGuidance } from '../task-delivery/verifier-gate-guidance';

/** Every entry-point → verifier request across duo, solo and trio. */
const requestPairs = (['duo', 'solo', 'trio'] as const).flatMap((teamId) =>
  listHandoffTemplatePairs(teamId).filter(
    (pair) => pair.toRole === 'verifier' && pair.fromRole !== 'verifier'
  )
);

/** Every verifier → entry-point verdict across duo, solo and trio. */
const verdictPairs = (['duo', 'solo', 'trio'] as const).flatMap((teamId) =>
  listHandoffTemplatePairs(teamId).filter(
    (pair) => pair.fromRole === 'verifier' && pair.toRole !== 'verifier'
  )
);

function renderPair(pair: HandoffTemplatePair): string {
  const rendered = renderHandoffTemplate(pair);
  if (!rendered) {
    throw new Error(`no handoff template for ${pair.teamId}:${pair.fromRole}->${pair.toRole}`);
  }
  return rendered;
}

describe('verifier request deliverable contract', () => {
  test('accepts delivery report evidence twice in the code evidence line', () => {
    const evidence = renderPair(requestPairs.find((pair) => pair.teamId === 'trio')!);
    const phrase = 'quoted in a message or under `## Delivery reports`';
    expect(evidence.split(phrase)).toHaveLength(3);
  });

  test('covers an entry-point request in every team shape', () => {
    expect(new Set(requestPairs.map((pair) => pair.teamId))).toEqual(
      new Set(['duo', 'solo', 'trio'])
    );
  });

  test.each(requestPairs)(
    '$teamId $fromRole → verifier names the deliverable type before User message id',
    (pair) => {
      const request = renderPair(pair);
      const typeSection = request.indexOf('\n## Deliverable type\n');

      expect(typeSection).toBeGreaterThan(request.indexOf('\n## Round\n'));
      expect(typeSection).toBeLessThan(request.indexOf('\n## User message id\n'));
    }
  );

  test.each(requestPairs)(
    '$teamId $fromRole → verifier lists the evidence for every deliverable type before the body',
    (pair) => {
      const request = renderPair(pair);
      const bodyStart = request.indexOf('\n## Round\n');

      for (const type of VERIFIER_DELIVERABLE_TYPES) {
        const bullet = request.indexOf(`- \`${type}\`: `);
        expect(bullet).toBeGreaterThan(-1);
        expect(bullet).toBeLessThan(bodyStart);
      }
    }
  );

  test.each(requestPairs)(
    '$teamId $fromRole → verifier states the record-before-request and pending-after-verdict rule',
    (pair) => {
      const request = renderPair(pair);
      const bodyStart = request.indexOf('\n## Round\n');
      const pendingRule = request.indexOf('`pending after verdict: <step>`');

      expect(request).toContain(
        'Record its command and result in a message listed under Log message ids'
      );
      expect(request).toContain('`chatroom backlog mark-for-review`');
      expect(pendingRule).toBeGreaterThan(-1);
      expect(pendingRule).toBeLessThan(bodyStart);
    }
  );

  test.each(requestPairs)(
    '$teamId $fromRole → verifier Known gaps names pending-after-verdict steps',
    (pair) => {
      expect(renderPair(pair)).toContain(
        '## Known gaps\n<anything incomplete, including each `pending after verdict: <step>` line, or exactly `None.`>'
      );
    }
  );

  test('the gate and every request template render the same request rule', () => {
    const lines: string[] = [];
    appendVerifierGateGuidance(lines, { reworkRole: 'builder', cli: 'chatroom' });
    const gate = lines.join('\n');

    for (const rendered of [gate, ...requestPairs.map(renderPair)]) {
      expect(rendered.split(VERIFIER_REQUEST_RULE)).toHaveLength(2);
    }
  });

  test.each(requestPairs)(
    '$teamId $fromRole → verifier request states the shared request rule',
    (pair) => {
      const request = renderPair(pair);

      expect(request).toContain(VERIFIER_REQUEST_RULE);
      expect(request).not.toContain('whenever the task produced a deliverable');
    }
  );

  test.each(verdictPairs)(
    '$teamId $fromRole → verifier verdict reads user expectations by deliverable type',
    (pair) => {
      const verdict = renderPair(pair);

      expect(verdict).toContain('the deliverable type(s) named in the request');
      expect(verdict).toContain('None applicable.');
      expect(verdict).toContain('## Coding standards conformance');
      expect(verdict).toContain('`coding-standards-audit`');
      expect(verdict).not.toContain('missing —');
      expect(verdict).not.toContain('stale —');
      expect(verdict).not.toContain('revised —');
      expect(verdict).toContain(
        'each `pending after verdict` step the request listed that you accepted under step 4a'
      );
      expect(verdict).toContain(
        '## Objective\n<user message id, the New Session marker id or `none`, any prior user messages used, objective in 1-2 sentences>'
      );
    }
  );
});

describe('coordinator gate deliverable contract', () => {
  const gate = (() => {
    const lines: string[] = [];
    appendVerifierGateGuidance(lines, { reworkRole: 'builder', cli: 'chatroom' });
    return lines.join('\n');
  })();

  test('lists the evidence for every deliverable type before round 1 is sent', () => {
    const stepOne = gate.indexOf('1. Send the request with the `verifier` template');
    for (const type of VERIFIER_DELIVERABLE_TYPES) {
      const bullet = gate.indexOf(`- \`${type}\`: `);
      expect(bullet).toBeGreaterThan(stepOne);
    }
  });

  test('states the record-before-request and pending-after-verdict rules', () => {
    expect(gate).toContain(
      'Record its command and result in a message listed under Log message ids'
    );
    expect(gate).toContain('`pending after verdict: <step>`');
    expect(gate).toContain(
      "record each named deliverable's evidence in a message or under `## Delivery reports` before the request"
    );
  });

  test('triggers on file changes and discloses the no-file skip', () => {
    expect(gate).toContain('The verifier is mainly for the coding work.');
    expect(gate).toContain(VERIFIER_REQUEST_RULE);
    expect(gate).toContain('Verifier review: not required (no file changes)');
    expect(gate).not.toContain('conversation only');
    expect(gate).not.toContain('If this task involved code changes');
  });

  test('keeps commit, push, PR, and check evidence under the code deliverable', () => {
    for (const phrase of [
      'commit hashes',
      'pushed and clean-tree evidence',
      'the PR URL when a PR was raised',
      'typecheck, lint, and test results',
    ]) {
      expect(gate).toContain(phrase);
    }
  });

  test('ACHIEVED runs each pending-after-verdict step before delivering', () => {
    expect(gate).toContain('first run any `pending after verdict:` step your request listed');
  });
});

describe('verifier guidance deliverable contract', () => {
  const guidance = getVerifierGuidance({
    nativeIntegration: false,
    recipientRole: 'planner',
    cli: 'chatroom',
  });

  test('guidance has no mode-dependent user expectations', () => {
    expect(guidance).not.toContain(['##', 'Mode'].join(' '));
    expect(guidance).not.toContain(['In code', 'modes'].join(' '));
    expect(guidance).not.toContain(['In', '`chat`', 'mode'].join(' '));
    expect(guidance).not.toContain('chat mode');
    expect(guidance).toContain('4b. Coding standards audit.');
    expect(guidance).toContain(
      'Publish one `coding-standards-audit` document per verification round'
    );
    expect(guidance).toContain('--kind coding-standards-audit');
    expect(guidance).toContain('4c. Delivery reports');
    expect(guidance).toContain('--expect-version');
    expect(guidance).not.toContain('A revised audit needs a fresh citation');
    expect(guidance).not.toContain(
      'A missing, stale, or unverified applicable audit is insufficient evidence for `ACHIEVED`.'
    );
    expect(guidance).toContain(
      'Apply the expectations for each deliverable type that the request names'
    );
  });

  test.each(VERIFIER_DELIVERABLE_TYPES)('step 4a names the %s deliverable expectations', (type) => {
    expect(guidance).toContain(`   - \`${type}\`: `);
  });

  test('non-code deliverables do not demand files changed or Code Change Verification', () => {
    expect(guidance).toContain(
      '`research`: the findings message with its sources; no files-changed or Code Change Verification expectation.'
    );
    expect(guidance).toContain(
      '`review`: the review report message, naming its reviewed target; no files-changed or Code Change Verification expectation.'
    );
  });

  test('step 5 requires logged evidence for each requirement', () => {
    expect(guidance).toContain('Find evidence for every requirement in the logs alone.');
    expect(guidance).toContain('Never state that tests passed unless a log reports it');
  });

  test('names the coding work as its main job', () => {
    expect(guidance).toContain('main job is to check the coding work');
    expect(guidance).toContain('whether the change is correct');
    expect(guidance).toContain('advisory and read-only');
    expect(guidance).toContain('Run no test the user did not ask for');
    expect(guidance).toContain('Log message ids');
  });
});
