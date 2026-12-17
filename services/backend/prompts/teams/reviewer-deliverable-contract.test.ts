import {
  TEAM_PRESET_IDS,
  TEAM_PRESETS,
  type TeamPresetId,
} from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import { RECIPIENT_CONTEXT_EXPECTATIONS } from './cross-role-script-audit';
import {
  REVIEWER_DELIVERABLE_TYPES,
  REVIEWER_VERIFICATION_REQUEST_RULE,
} from './reviewer-verification';
import { renderRolePrompt } from './role-prompt-characterisation';
import {
  listHandoffTemplatePairs,
  renderHandoffTemplate,
  type HandoffTemplatePair,
} from '../cli/handoff-templates';
import { getReviewerGuidance } from '../cli/roles/reviewer';
import { appendReviewerGateGuidance } from '../task-delivery/reviewer-gate-guidance';

/** Every entry-point → reviewer request across duo, solo and trio. */
const requestPairs = (['duo', 'solo', 'trio'] as const).flatMap((teamId) =>
  listHandoffTemplatePairs(teamId).filter(
    (pair) => pair.toRole === 'reviewer' && pair.fromRole !== 'reviewer'
  )
);

/** Every reviewer → entry-point verdict across duo, solo and trio. */
const verdictPairs = (['duo', 'solo', 'trio'] as const).flatMap((teamId) =>
  listHandoffTemplatePairs(teamId).filter(
    (pair) => pair.fromRole === 'reviewer' && pair.toRole !== 'reviewer'
  )
);

function renderPair(pair: HandoffTemplatePair): string {
  const rendered = renderHandoffTemplate(pair);
  if (!rendered) {
    throw new Error(`no handoff template for ${pair.teamId}:${pair.fromRole}->${pair.toRole}`);
  }
  return rendered;
}

describe('reviewer request deliverable contract', () => {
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
    '$teamId $fromRole → reviewer names the deliverable type before User message id',
    (pair) => {
      const request = renderPair(pair);
      const typeSection = request.indexOf('\n## Deliverable type\n');

      expect(typeSection).toBeGreaterThan(request.indexOf('\n## Round\n'));
      expect(typeSection).toBeLessThan(request.indexOf('\n## User message id\n'));
    }
  );

  test.each(requestPairs)(
    '$teamId $fromRole → reviewer lists the evidence for every deliverable type before the body',
    (pair) => {
      const request = renderPair(pair);
      const bodyStart = request.indexOf('\n## Round\n');

      for (const type of REVIEWER_DELIVERABLE_TYPES) {
        const bullet = request.indexOf(`- \`${type}\`: `);
        expect(bullet).toBeGreaterThan(-1);
        expect(bullet).toBeLessThan(bodyStart);
      }
    }
  );

  test.each(requestPairs)(
    '$teamId $fromRole → reviewer states the record-before-request and pending-after-verdict rule',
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
    '$teamId $fromRole → reviewer Known gaps names pending-after-verdict steps',
    (pair) => {
      expect(renderPair(pair)).toContain(
        '## Known gaps\n<anything incomplete, including each `pending after verdict: <step>` line, or exactly `None.`>'
      );
    }
  );

  test('the gate and every request template render the same request rule', () => {
    const lines: string[] = [];
    appendReviewerGateGuidance(lines, { reworkRole: 'builder', cli: 'chatroom' });
    const gate = lines.join('\n');

    for (const rendered of [gate, ...requestPairs.map(renderPair)]) {
      expect(rendered.split(REVIEWER_VERIFICATION_REQUEST_RULE)).toHaveLength(2);
    }
  });

  test.each(requestPairs)(
    '$teamId $fromRole → reviewer request states the shared request rule',
    (pair) => {
      const request = renderPair(pair);

      expect(request).toContain(REVIEWER_VERIFICATION_REQUEST_RULE);
      expect(request).not.toContain('whenever the task produced a deliverable');
    }
  );

  test.each(verdictPairs)(
    '$teamId $fromRole → reviewer verdict reads user expectations by deliverable type',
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

describe('reviewer pass on demand contract', () => {
  const gate = (() => {
    const lines: string[] = [];
    appendReviewerGateGuidance(lines, { reworkRole: 'builder', cli: 'chatroom' });
    return lines.join('\n');
  })();

  /** The approved on-demand gate line, pinned so a helper edit cannot silently change it. */
  const REVIEWER_PASS_GATE =
    '- **Reviewer pass on demand:** when task delivery includes a `<reviewer-gate>` block, follow it before handing off to `user`. The `reviewer` handoff template defines the review and verification requests.';

  /** Sentences that require a reviewer pass for file-changing work. */
  const MANDATORY_REVIEWER_TRIGGERS = [
    'complete any required review',
    'before delivery when its criteria apply',
    "when the `reviewer` template's criteria apply",
    'Request a review before delivery for code-producing work',
    'Skip a review only for',
    'request a `reviewer` verification, then deliver to `user`',
  ] as const;

  /** Entry point → reviewer request template for a preset team. */
  function renderEntryPointReviewerRequest(teamId: TeamPresetId): string {
    const entryPoint = TEAM_PRESETS[teamId].entryPoint;
    const pair = listHandoffTemplatePairs(teamId).find(
      (candidate) => candidate.fromRole === entryPoint && candidate.toRole === 'reviewer'
    );
    if (!pair) throw new Error(`no ${teamId} ${entryPoint} → reviewer template`);
    return renderPair(pair);
  }

  test('the reviewer gate renders the on-demand rule once', () => {
    expect(gate.split(REVIEWER_VERIFICATION_REQUEST_RULE)).toHaveLength(2);
  });

  test.each([...TEAM_PRESET_IDS])(
    '%s entry point requests a reviewer pass on demand and carries the reviewer context',
    (teamId) => {
      const team = {
        teamId,
        teamName: TEAM_PRESETS[teamId].name,
        teamRoles: [...TEAM_PRESETS[teamId].roles],
      };
      const entryPoint = TEAM_PRESETS[teamId].entryPoint;
      const prompt = renderRolePrompt(team, entryPoint);
      const request = renderEntryPointReviewerRequest(teamId);

      // Entry point → reviewer: the on-demand gate renders once, and no prompt restores a mandatory pass.
      expect(prompt.split(REVIEWER_PASS_GATE)).toHaveLength(2);
      expect(prompt).not.toContain('**Verify before delivering:**');
      for (const trigger of MANDATORY_REVIEWER_TRIGGERS) {
        expect(prompt).not.toContain(trigger);
        expect(request).not.toContain(trigger);
      }

      // The gate block and the request template state the same on-demand rule once.
      expect(request.split(REVIEWER_VERIFICATION_REQUEST_RULE)).toHaveLength(2);

      // Reviewer → entry point: the request still supplies every token the reviewer expects.
      for (const token of Object.values(
        RECIPIENT_CONTEXT_EXPECTATIONS.reviewer.requiredBySender
      ).flat()) {
        expect(request).toContain(token);
      }
    }
  );
});

describe('coordinator gate deliverable contract', () => {
  const gate = (() => {
    const lines: string[] = [];
    appendReviewerGateGuidance(lines, { reworkRole: 'builder', cli: 'chatroom' });
    return lines.join('\n');
  })();

  test('lists the evidence for every deliverable type before round 1 is sent', () => {
    const stepOne = gate.indexOf('1. Send the request with the `reviewer` template');
    for (const type of REVIEWER_DELIVERABLE_TYPES) {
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

  test('states the on-demand trigger without a no-file skip disclosure', () => {
    expect(gate).toContain(REVIEWER_VERIFICATION_REQUEST_RULE);
    expect(gate).not.toContain('Reviewer verification: not required (no file changes)');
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

describe('reviewer guidance deliverable contract', () => {
  const guidance = getReviewerGuidance({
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

  test.each(REVIEWER_DELIVERABLE_TYPES)('step 4a names the %s deliverable expectations', (type) => {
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

  test('inspects the named artifacts and judges from chatroom logs', () => {
    expect(guidance).toContain(
      "responsible for inspecting the artifacts the planner names and for judging from chatroom logs whether the user's request was achieved"
    );
    expect(guidance).toContain('advisory and read-only');
    expect(guidance).toContain('Run no test the user did not ask for');
    expect(guidance).toContain('Log message ids');
  });
});
