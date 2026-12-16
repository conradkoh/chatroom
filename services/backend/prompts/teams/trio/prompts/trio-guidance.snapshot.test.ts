/**
 * Snapshot safety net for the trio team's role guidance.
 *
 * Captures the coordinator, specifier, and builder guidance in CLI and native
 * variants through the public selector dispatcher, plus the specialist
 * fallback. Any accidental prose or dispatch drift fails here.
 */

import { TEAM_PRESETS } from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import { getHandoffContinuityRule } from '../../../native/session-continuity';
import { buildSelectorContext, getRoleGuidanceFromContext } from '../../../selector-context';

const CHATROOM_ID = 'test-chatroom-id';
const CONVEX_URL = 'http://127.0.0.1:3210';

/** Trio's configured roles, copied out of the readonly preset. */
const TRIO_TEAM_ROLES = [...TEAM_PRESETS.trio.roles];

/** Guidance variant: CLI harness versus native task injection. */
const GUIDANCE_VARIANTS = [
  ['cli', false],
  ['native', true],
] as const;

function getGuidance(role: string, nativeIntegration: boolean): string {
  return getRoleGuidanceFromContext(
    buildSelectorContext({
      role,
      teamRoles: TRIO_TEAM_ROLES,
      teamName: 'Trio',
      teamId: 'trio',
      convexUrl: CONVEX_URL,
      chatroomId: CHATROOM_ID,
      nativeIntegration,
    })
  );
}

describe('trio role guidance', () => {
  test.each(GUIDANCE_VARIANTS)('coordinator guidance (%s)', (variant, nativeIntegration) => {
    const guidance = getGuidance('coordinator', nativeIntegration);

    expect(guidance).toMatchSnapshot(variant);
    expect(guidance).toContain(`chatroom messages download --chatroom-id="${CHATROOM_ID}"`);
    expect(guidance).toContain('**Never hand off to `builder`.**');
    expect(guidance).toContain('**Only you can hand off to `user`**');
    // The direct edge is stated once, on the bullet that also forbids coordinator→builder.
    expect(guidance.match(/Only `specifier` ↔ `builder` hand off directly/g)).toHaveLength(1);
    expect(guidance).not.toContain('All coordination goes through you');
    expect(guidance).toContain('**single point of contact**');
    expect(guidance).toContain('**A brief selects; it does not author.**');
    expect(guidance).not.toContain('## Session model');
    expect(guidance.match(/```mermaid/g)).toHaveLength(1);
    expect(guidance).toContain('before any specifier delegation');
    expect(guidance).not.toContain('before any builder delegation');
    expect(guidance).toContain('**Product manager before scoping a new ambiguous feature:**');
    expect(guidance).toContain('Only the entry point (`coordinator`) activates it.');
    expect(guidance).toContain('Skip it for small bug fixes, for unambiguous requests');
    expect(guidance).toContain('**Bug reports go to triage first:**');
    expect(guidance.indexOf('**Product manager before scoping')).toBeLessThan(
      guidance.indexOf('**Bug reports go to triage first:**')
    );
    expect(guidance).toContain('**Group requirements into work packages.**');
    expect(guidance).toContain(
      '**Handoff budget to `specifier` — one implementation handoff per user task.**'
    );
    expect(guidance).toContain(
      'Two handoffs are outside the budget. One is a rework package sent because the `reviewer` found the delivered work incomplete. The other is a re-scoped package after the specifier handed back `blocked` or `partial`.'
    );
    expect(guidance).toContain(
      'The budget also allows successive dependent packages when an accepted Refactor-first recommendation requires them. It also allows them when a larger task is divided by decisions from `architect`, `product-manager`, or `uiux-engineer`.'
    );
    expect(guidance).not.toContain(
      'For a larger task that brings in more members — `architect`, `product-manager`, or `uiux-engineer` — the budget does not apply'
    );
    expect(guidance).toContain(
      'For an architect recommendation, clear the architecture gate before packaging. When the recommendation is Refactor-first, send a refactor-only package with the cited design and preservation checks. Put its report and proof in the reassessment handoff to the architect before packaging the original request.'
    );
    const refactorOnlyAt = guidance.indexOf(
      'send a refactor-only package with the cited design and preservation checks'
    );
    const reassessmentAt = guidance.indexOf(
      'Put its report and proof in the reassessment handoff to the architect before packaging the original request.'
    );
    expect(refactorOnlyAt).toBeGreaterThan(-1);
    expect(reassessmentAt).toBeGreaterThan(refactorOnlyAt);
    expect(guidance).toContain('when an accepted Refactor-first recommendation requires them');
    expect(guidance).toContain(
      'When the task spans several packages, send them one at a time, in dependency order, and review each report before sending the next.'
    );
    expect(guidance).not.toContain('Send packages one at a time');
    expect(guidance.indexOf('**Handoff budget to `specifier`')).toBeGreaterThan(
      guidance.indexOf('**Group requirements into work packages.**')
    );
    expect(guidance.indexOf('**Handoff budget to `specifier`')).toBeLessThan(
      guidance.indexOf('**Plans are optional and only `architect` writes one.**')
    );
    expect(guidance).toContain('**Plans are optional and only `architect` writes one.**');
    expect(guidance).not.toContain('**No plan by default.**');
    expect(guidance).toContain('Plan: required');
    expect(guidance).toContain(
      'Use no optional specialist: no `product-manager`, `architect`, `researcher`, `prompt-engineer`, `uiux-engineer`, `triage`, `game-asset-designer`, or `reviewer`.'
    );
    expect(guidance).not.toContain('Use no ephemeral specialist');
    expect(guidance).toContain(
      'In an extended coding task, hand off to `reviewer` before delivery when its criteria apply'
    );
    expect(guidance).toContain('exactly one builder pass');
    expect(guidance).toContain('`## Plan phases`');
    expect(guidance).toContain('after 2 failed rework deliveries on a package');
    expect(guidance).not.toContain('first pass');
    expect(guidance).not.toContain('You hold the plan');
    expect(guidance).not.toContain('The specifier decides the work');
    expect(guidance).not.toMatch(
      /Size each work package|Send one package at a time|One slice per specifier session/i
    );
    expect(guidance).not.toContain('copy the remaining slice plan');
  });

  test.each(GUIDANCE_VARIANTS)('specifier guidance (%s)', (variant, nativeIntegration) => {
    const guidance = getGuidance('specifier', nativeIntegration);

    expect(guidance).toMatchSnapshot(variant);
    expect(guidance).not.toMatch(/handoff budget/i);
    expect(guidance).toContain(`chatroom messages download --chatroom-id="${CHATROOM_ID}"`);
    expect(guidance).toContain('never hand off to `user`');
    expect(guidance).toContain('Your handoff targets are `builder` and `coordinator` only');
    expect(guidance).toContain(
      'Do not use `chatroom message(s) send` — it persists `senderRole=user` and bypasses the enforced handoff graph.'
    );
    expect(guidance).not.toContain('Run `chatroom handoff --next-role=<role>`');
    expect(guidance).not.toContain('the architect designs first and you delegate');
    expect(guidance).toContain(
      'Every handoff from `coordinator` starts you in a fresh session, including rework'
    );
    expect(guidance).not.toContain('(including to `user`)');
    if (!nativeIntegration) {
      expect(guidance).toContain(
        'rebuild context from the package and the thread, including `## Rework findings (prior delivery)`'
      );
      expect(guidance).toContain('after any handoff, run `get-next-task`');
      expect(guidance).toContain(getHandoffContinuityRule(false, { includeUser: false }));
    }
    expect(guidance).toContain(
      `chatroom skill activate code-review --chatroom-id="${CHATROOM_ID}" --role="specifier"`
    );
    expect(guidance).toContain(
      'Findings in the report name the file, the line where known, and the failing requirement.'
    );
    expect(guidance).toContain(
      '**Scope gaps go to `coordinator`; you never activate `product-manager`.**'
    );
    expect(guidance).toContain('Do not try to contact `product-manager`');
    expect(guidance).not.toContain('**Product manager before scoping a new ambiguous feature:**');
    expect(guidance).not.toContain('hand off to `product-manager`');
    expect(guidance).toContain('**There is no second builder pass.**');
    expect(guidance).toContain('exactly once per package');
    expect(guidance).toContain('Report `delivered` only when');
    expect(guidance).toContain('Never split a package yourself');
    expect(guidance).toContain(
      `chatroom plan read --chatroom-id="${CHATROOM_ID}" --role="specifier" --plan-id="<planId>" --phase="<Pn>"`
    );
    expect(guidance).not.toContain('chatroom plan publish');
    expect(guidance).not.toContain('plan view-template');
    expect(guidance).not.toContain('--supersedes');
    expect(guidance).not.toContain('round-final');
    expect(guidance).not.toContain('Delegation cost and batching');
    expect(guidance).not.toMatch(/hand off back to `builder`|For rework/i);
  });

  test('specifier guidance names only plan errors the CLI prints', () => {
    const guidance = getGuidance('specifier', false);

    expect(guidance).not.toContain('PHASE_NOT_FOUND');
    expect(guidance).not.toContain('PLAN_NOT_FOUND');
    expect(guidance).toContain('Document not found: <id>');
    expect(guidance).toContain('Plan not found: <planId>');
  });

  test.each(GUIDANCE_VARIANTS)('builder guidance (%s)', (variant, nativeIntegration) => {
    const guidance = getGuidance('builder', nativeIntegration);

    expect(guidance).toMatchSnapshot(variant);
    expect(guidance).not.toMatch(/handoff budget/i);
    expect(guidance).toContain(`chatroom messages download --chatroom-id="${CHATROOM_ID}"`);
    expect(guidance).toContain('Your only handoff target is `specifier`');
    expect(guidance.startsWith(' ')).toBe(false);
    expect(guidance.startsWith('\n')).toBe(false);
    expect(guidance).not.toContain('(including to `user`)');
  });
});

/**
 * Workflow diagram in the coordinator guidance. Each subgraph is sliced out of
 * the rendered prompt, so a direct flow that gained a reviewer verification node fails here.
 */
function workflowSubgraph(guidance: string, label: 'Direct' | 'Minor' | 'Extended'): string {
  const match = new RegExp(`subgraph ${label}\\b([\\s\\S]*?)\\n\\s*end`).exec(guidance);
  if (!match?.[1]) throw new Error(`no ${label} subgraph in the coordinator guidance`);
  return match[1];
}

describe('trio coordinator workflow diagram', () => {
  const guidance = getGuidance('coordinator', false);

  test('renders one mermaid diagram with the three workflows', () => {
    expect(guidance).toContain('subgraph Direct');
    expect(guidance).toContain('subgraph Minor');
    expect(guidance).toContain('subgraph Extended');
    expect(guidance).toContain('Coordinator requests the reviewer verification');
    expect(guidance).toContain('Reviewer verifies the delivered work');
  });

  test('the direct flow answers without a reviewer verification', () => {
    const direct = workflowSubgraph(guidance, 'Direct');

    expect(direct).not.toMatch(/verifier|reviewer/i);
    expect(direct).toContain('Coordinator answers from the conversation');
  });

  test('the minor flow makes one specifier brief and one builder pass, then verifies', () => {
    const minor = workflowSubgraph(guidance, 'Minor');

    expect(minor.match(/Specifier writes one brief/g)).toHaveLength(1);
    expect(minor.match(/Builder implements once/g)).toHaveLength(1);
    expect(minor.match(/[Rr]eviewer/g)).toHaveLength(1);
    expect(minor.indexOf('Coordinator requests the reviewer verification')).toBeGreaterThan(
      minor.indexOf('Builder implements once')
    );
    expect(minor.indexOf('Coordinator requests the reviewer verification')).toBeLessThan(
      minor.indexOf('U4([User])')
    );
  });

  test('the extended flow clears every specialist, then reviews and verifies', () => {
    const extended = workflowSubgraph(guidance, 'Extended');

    for (const role of [
      'product-manager',
      'architect',
      'researcher',
      'prompt-engineer',
      'uiux-engineer',
      'triage',
      'game-asset-designer',
    ]) {
      expect(extended).toContain(role);
    }
    expect(extended).toMatch(/reviewer/i);
    expect(extended.indexOf('Reviewer verifies the delivered work')).toBeGreaterThan(
      extended.indexOf('Reviewer checks the change')
    );
    expect(extended.indexOf('Reviewer verifies the delivered work')).toBeLessThan(
      extended.indexOf('U6([User])')
    );
  });
});

describe('trio specialist guidance fallback', () => {
  test('architect guidance hands back to the coordinator', () => {
    const guidance = getGuidance('architect', false);

    expect(guidance).toContain('--next-role="coordinator"');
  });
});

describe('trio rework handoff context', () => {
  test('a rework handoff is a fresh specifier package on both sides of the trio edge', () => {
    for (const [, nativeIntegration] of GUIDANCE_VARIANTS) {
      const coordinator = getGuidance('coordinator', nativeIntegration);
      const specifier = getGuidance('specifier', nativeIntegration);
      expect(coordinator).toContain(
        '**Handoff budget to `specifier` — one implementation handoff per user task.**'
      );
      expect(coordinator).toContain(
        'Two handoffs are outside the budget. One is a rework package sent because the `reviewer` found the delivered work incomplete'
      );
      expect(specifier).toContain(
        'Every handoff from `coordinator` starts you in a fresh session, including rework'
      );
      expect(specifier).toContain('## Rework findings (prior delivery)');
    }
  });
});

describe('handoff budget team isolation', () => {
  test.each(GUIDANCE_VARIANTS)(
    'duo and solo guidance have no trio budget (%s)',
    (_variant, nativeIntegration) => {
      for (const teamId of ['duo', 'solo'] as const) {
        const role = teamId === 'duo' ? 'planner' : 'solo';
        const guidance = getRoleGuidanceFromContext(
          buildSelectorContext({
            role,
            teamRoles: [...TEAM_PRESETS[teamId].roles],
            teamName: teamId === 'duo' ? 'Duo' : 'Solo',
            teamId,
            convexUrl: CONVEX_URL,
            chatroomId: CHATROOM_ID,
            nativeIntegration,
          })
        );
        expect(guidance).not.toMatch(/handoff budget/i);
      }
    }
  );
});
