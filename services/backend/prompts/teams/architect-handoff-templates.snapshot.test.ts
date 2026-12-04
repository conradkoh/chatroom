import {
  TEAM_PRESET_IDS,
  TEAM_PRESETS,
  type TeamPresetId,
} from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import { viewHandoffTemplate } from '../cli/handoff/view-template';
import {
  listHandoffTemplatePairs,
  renderHandoffTemplate,
  type HandoffTemplatePair,
} from '../cli/handoff-templates';
import { buildSelectorContext, getRoleGuidanceFromContext } from '../selector-context';

/** Every pair in either team shape whose sender or recipient is the architect. */
const architectPairs = [
  ...listHandoffTemplatePairs('duo'),
  ...listHandoffTemplatePairs('solo'),
  ...listHandoffTemplatePairs('trio'),
].filter((pair) => pair.fromRole === 'architect' || pair.toRole === 'architect');

function renderPair(pair: HandoffTemplatePair): string {
  const template = renderHandoffTemplate(pair);
  if (!template) {
    throw new Error(`no handoff template for ${pair.teamId}:${pair.fromRole}->${pair.toRole}`);
  }
  return template;
}

/** The whole-line body of a `## ` section, from its heading line to the next `## ` heading. */
function wholeLineSection(markdown: string, heading: string): string {
  const lines = markdown.split('\n');
  const start = lines.indexOf(heading);
  if (start === -1) throw new Error(`missing heading line: ${heading}`);
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start, end === -1 ? lines.length : end).join('\n');
}

/** The published design precedes the short handoff, which begins at this intro line. */
const SHORT_HANDOFF_INTRO = 'The handoff body — this is the whole message.';

describe('architect handoff template snapshots', () => {
  test.each(architectPairs)('$teamId $fromRole → $toRole renders the complete contract', (pair) => {
    expect(renderPair(pair)).toMatchSnapshot();
  });
});

describe('architect handoff template — escalation contract', () => {
  const architectToEntryPointPairs = architectPairs.filter((pair) => pair.fromRole === 'architect');

  test.each(architectToEntryPointPairs)(
    '$teamId architect → $toRole keeps the design sections in order',
    (pair) => {
      const template = renderPair(pair);
      const headings = [
        '## Summary',
        '## Task classification and recommendation',
        '## Smallest viable change',
        '## Scope/risk trade-off',
        '## Goal',
        '## Reproduction path',
        '## Key Knowledge for High Quality Bar',
        '## Force Multipliers',
        '## Contract propagation',
        '## Files to implement (exhaustive, file-level)',
        `## Shared contracts (${pair.toRole}-owned)`,
        '## Requirements (acceptance criteria)',
        '## Verification environment',
        '## What to avoid',
        '## Skills to activate',
        '## Out of scope',
        '## Escalation items for the user',
      ];
      // Match section headings as whole lines: section bodies may reference another heading name inline.
      const headingLines = template.split('\n').filter((line) => line.startsWith('## '));

      let previousIndex = -1;
      for (const heading of headings) {
        const index = headingLines.indexOf(heading);
        expect(index, heading).toBeGreaterThan(-1);
        expect(index, heading).toBeGreaterThan(previousIndex);
        previousIndex = index;
      }
    }
  );

  test.each(architectToEntryPointPairs)(
    '$teamId architect → $toRole leaves scope/risk to the entry point and escalates to the user by criteria',
    (pair) => {
      const template = renderPair(pair);
      const publishedDesign = template.slice(0, template.indexOf(SHORT_HANDOFF_INTRO));
      const scopeRisk = wholeLineSection(publishedDesign, '## Scope/risk trade-off');
      const escalation = wholeLineSection(publishedDesign, '## Escalation items for the user');

      expect(scopeRisk).toContain('Ask the entry point to decide which risk to accept.');
      expect(scopeRisk).toContain(
        'Write exactly `None observed.` when there is no material trade-off'
      );
      expect(escalation).toContain('list only user-owned escalations from the architect guidance');
      expect(escalation).toContain('Write exactly `None observed.` when none qualify');
      expect(escalation).not.toContain('Ask the entry point to decide which risk to accept');
    }
  );
});

/**
 * Cross-role audit: the refactor-first return contract, rendered through the
 * public preset selector and the `handoff view-template` renderer. It reads
 * template obligations only; no model runs.
 */

/** Asserts each whole-line heading exists and appears after the previous one. */
function expectHeadingOrder(markdown: string, headings: readonly string[]): void {
  const lines = markdown.split('\n');
  let previous = -1;
  for (const heading of headings) {
    const index = lines.indexOf(heading);
    expect(index, heading).toBeGreaterThan(previous);
    previous = index;
  }
}

function renderEntryPointGuidance(teamId: TeamPresetId): string {
  return getRoleGuidanceFromContext(
    buildSelectorContext({
      role: TEAM_PRESETS[teamId].entryPoint,
      teamRoles: [...TEAM_PRESETS[teamId].roles],
      teamName: TEAM_PRESETS[teamId].name,
      teamId,
      convexUrl: 'http://127.0.0.1:3210',
      commandSurface: 'main' as const,
      chatroomId: 'test-chatroom-id',
      nativeIntegration: false,
    })
  );
}

/** Asserts the architecture gate orders proof before implementation, not merely mentions proof. */
function expectProofBeforeImplementation(gate: string): void {
  expect(gate).toContain(
    'Before starting or delegating implementation, read the cited design, resolve its scope/risk trade-off and confirm a runnable primary proof.'
  );
}

/** Asserts the revisit obligation: delivery evidence is mandatory after Refactor-first. Test-only literal. */
function expectMandatoryRefactorDeliveryEvidence(reassessment: string): void {
  expect(reassessment).toContain(
    'After Refactor-first, include what landed, the exact revision, proof of preserved behavior, and the original outcome still pending.'
  );
}

const REFACTOR_FIRST_AUDIT_CASES = TEAM_PRESET_IDS.flatMap((teamId) =>
  (['chat', 'code'] as const).map((mode) => ({ teamId, mode }))
);

describe.each(REFACTOR_FIRST_AUDIT_CASES)(
  'refactor-first audit: $teamId $mode',
  ({ teamId, mode }) => {
    test('refactor-first returns to the architect with delivery evidence before original work', () => {
      const entryPoint = TEAM_PRESETS[teamId].entryPoint;
      const guidance = renderEntryPointGuidance(teamId);
      const request = viewHandoffTemplate({ teamId, mode, from: entryPoint, to: 'architect' });
      const report = viewHandoffTemplate({ teamId, mode, from: 'architect', to: entryPoint });
      const markerAt = report.indexOf(SHORT_HANDOFF_INTRO);
      expect(markerAt, 'short handoff marker').toBeGreaterThan(-1);
      const publishedDesign = report.slice(0, markerAt);
      const shortReport = report.slice(markerAt);

      // 1. The first request: authoritative source, smallest change, evidence and proof constraints.
      expect(request).toContain('The injected `<user-message>` is the authoritative request.');
      expect(request).toContain(
        'Ask for the smallest viable change first, including when revisiting an earlier recommendation.'
      );
      expect(request).toContain('Ask the architect to classify the task and recommend one option.');
      expect(wholeLineSection(request, '## Request and evidence')).toContain(
        "the reporter's reproduction and expected result for a bug"
      );
      expect(wholeLineSection(request, '## Request and evidence')).toContain('evidence citations');
      expect(wholeLineSection(request, '## Verification constraints')).toContain(
        'the checks and fixtures available in the current session'
      );
      expect(wholeLineSection(request, '## Verification constraints')).toContain(
        'any environment or access the primary proof will need'
      );
      expect(request).toContain('## Grounding');
      expect(request).toContain(
        `Publish the design and hand back to \`${entryPoint}\` for coordination.`
      );
      if (teamId === 'trio') {
        expect(request).toContain('**Plan (optional — default none).**');
      }

      // 2. The published design: one recommendation, bounded refactor, baseline before detail.
      expectHeadingOrder(publishedDesign, [
        '## Summary',
        '## Task classification and recommendation',
        '## Smallest viable change',
        '## Scope/risk trade-off',
        '## Goal',
        '## Reproduction path',
        '## Key Knowledge for High Quality Bar',
        '## Force Multipliers',
        '## Contract propagation',
        '## Files to implement (exhaustive, file-level)',
        '## Requirements (acceptance criteria)',
        '## Verification environment',
        '## Out of scope',
        '## Escalation items for the user',
      ]);
      const classification = wholeLineSection(
        publishedDesign,
        '## Task classification and recommendation'
      );
      expect(classification).toContain(
        'Name one recommendation from Minimal fix, Refactor-first, or Full design'
      );
      expect(classification).toContain(
        'identify the blocking weakness, the bounded refactor and the behavior it preserves'
      );
      expect(classification).toContain(
        "Ask the entry point to return for the original request's recommendation after verifying the refactor"
      );
      const baseline = wholeLineSection(publishedDesign, '## Smallest viable change');
      expect(baseline).toContain('what it leaves uncovered');
      expect(baseline).toContain('name the specific blocker');
      expect(baseline).toContain('name its added cost');
      expect(baseline).toContain('the operational cost');
      expect(wholeLineSection(publishedDesign, '## Reproduction path')).toContain(
        'trace the affected path through its post-action writer and reader'
      );
      expect(wholeLineSection(publishedDesign, '## Contract propagation')).toContain(
        'producer → transformer → consumer → test row'
      );
      expect(wholeLineSection(publishedDesign, '## Requirements (acceptance criteria)')).toContain(
        'For Refactor-first, pin the behavior the refactor preserves.'
      );
      const verification = wholeLineSection(publishedDesign, '## Verification environment');
      expect(verification).toContain(
        'what requires a disposable daemon, room, browser or other environment'
      );
      expect(verification).toContain(
        'name the gap for the entry point to resolve before implementation'
      );

      // Entry-point-owned risk and user-owned escalation stay in separate sections.
      const scopeRisk = wholeLineSection(publishedDesign, '## Scope/risk trade-off');
      expect(scopeRisk).toContain('Ask the entry point to decide which risk to accept');
      expect(scopeRisk).toContain(
        'Write exactly `None observed.` when there is no material trade-off'
      );
      const escalation = wholeLineSection(publishedDesign, '## Escalation items for the user');
      expect(escalation).toContain('list only user-owned escalations from the architect guidance');
      expect(escalation).toContain('Write exactly `None observed.` when none qualify');

      // The short report: versioned citation, recommendation, trade-off flag and return condition.
      const shortSummary = wholeLineSection(shortReport, '## Summary');
      expect(shortSummary).toContain('name the recommendation and its scope');
      expect(shortSummary).toContain(
        'Flag any scope/risk decision or primary proof gap for the entry point'
      );
      expect(shortSummary).toContain('For Refactor-first, state the condition for returning');
      expect(wholeLineSection(shortReport, '## Document ids')).toContain(
        '`<documentId>@<version>`'
      );
      expect(wholeLineSection(shortReport, '## Escalation items')).toContain('`None observed.`');

      // 3. The entry point: one architecture gate, proof-gated, ahead of the unchanged verifier gate.
      const gateLines = guidance
        .split('\n')
        .filter((line) => line.includes('**Architect before backend design changes:**'));
      expect(gateLines, 'architecture gate lines').toHaveLength(1);
      const gate = gateLines[0] ?? '';
      expectProofBeforeImplementation(gate);

      const lateProofGate = gate.replace(
        'Before starting or delegating implementation,',
        'After starting or delegating implementation,'
      );
      expect(lateProofGate).not.toBe(gate);
      expect(() => expectProofBeforeImplementation(lateProofGate)).toThrow();
      expect(gate).toContain(
        'If proof is unavailable, record the gap and pause the affected work or request a verifiable recommendation.'
      );
      expect(gate).toContain(
        'advance only the refactor and return for a new recommendation after verifying it'
      );
      expect(guidance).not.toContain("only after the architect's design returns to you");
      expect(guidance.indexOf(gate)).toBeLessThan(
        guidance.indexOf('- **Verify before delivering:**')
      );

      if (teamId === 'duo') {
        const delegation = viewHandoffTemplate({ teamId, mode, from: 'planner', to: 'builder' });
        expect(delegation).toContain(
          'Clear the architecture gate before delegating work that needs an architect recommendation.'
        );
        expect(delegation).not.toContain('you delegate only after its design returns');
      }

      // 4. Trio: the refactor-only package precedes the original package; the fresh package carries its slots.
      if (teamId === 'trio') {
        expect(guidance).toContain(
          'When the recommendation is Refactor-first, send a refactor-only package with the cited design and preservation checks.'
        );
        expect(
          guidance.indexOf(
            'send a refactor-only package with the cited design and preservation checks'
          )
        ).toBeLessThan(
          guidance.indexOf(
            'Put its report and proof in the reassessment handoff to the architect before packaging the original request.'
          )
        );
        expect(guidance).toContain(
          'The budget also allows successive dependent packages when an accepted Refactor-first recommendation requires them'
        );
        const specifierPackage = viewHandoffTemplate({
          teamId,
          mode,
          from: entryPoint,
          to: 'specifier',
        });
        expectHeadingOrder(specifierPackage, [
          '## Documents',
          '## Scope',
          '## Prior deliveries',
          '## Acceptance criteria',
        ]);
        expect(wholeLineSection(specifierPackage, '## Documents')).toContain(
          '`<documentId>@<version>`'
        );
        expect(wholeLineSection(specifierPackage, '## Scope')).toContain('- In scope:');
        expect(wholeLineSection(specifierPackage, '## Scope')).toContain('- Out of scope:');
      }

      // 5. The revisit returns to the same request with prior citation, delivered revision and proof.
      const reassessment = wholeLineSection(request, '## Reassessment');
      expect(reassessment).toContain('cite the prior design and state what changed');
      expectMandatoryRefactorDeliveryEvidence(reassessment);
      // Negative: every evidence term stays in order; only the lead-in makes evidence optional.
      const optionalEvidence = reassessment.replace(
        'After Refactor-first, include',
        'After Refactor-first, use the prior recommendation as evidence of completion or include'
      );
      expect(optionalEvidence).not.toBe(reassessment);
      expect(() => expectMandatoryRefactorDeliveryEvidence(optionalEvidence)).toThrow();
      expect(reassessment).toContain(
        'If the primary proof or scope/risk decision changed, include the decision and the resulting constraint'
      );
      expect(reassessment).toContain('Otherwise write `None.`');
    });
  }
);
