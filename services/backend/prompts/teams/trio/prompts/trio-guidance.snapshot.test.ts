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
      commandSurface: 'main' as const,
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
    expect(guidance).not.toContain('```mermaid');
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
    expect(guidance).toContain('**Plans are optional and only `architect` writes one.**');
    expect(guidance).not.toContain('**No plan by default.**');
    expect(guidance).toContain('Plan: required');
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
    expect(guidance).toContain('do not try to contact `product-manager`');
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
    expect(guidance).toContain(`chatroom messages download --chatroom-id="${CHATROOM_ID}"`);
    expect(guidance).toContain('Your only handoff target is `specifier`');
    expect(guidance.startsWith(' ')).toBe(false);
    expect(guidance.startsWith('\n')).toBe(false);
    expect(guidance).not.toContain('(including to `user`)');
  });
});

describe('trio specialist guidance fallback', () => {
  test('architect guidance hands back to the coordinator', () => {
    const guidance = getGuidance('architect', false);

    expect(guidance).toContain('--next-role="coordinator"');
  });
});
