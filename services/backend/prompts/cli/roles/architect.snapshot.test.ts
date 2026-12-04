import { describe, expect, test } from 'vitest';

import { getArchitectGuidance } from './architect';

/**
 * Asserts each fragment is present and appears after the previous one. Each fragment is
 * an independent known-good literal from the approved guidance; a missing fragment fails
 * on its own line rather than shifting the expectations after it.
 */
function expectFragmentsInOrder(text: string, fragments: readonly string[]): void {
  let previous = -1;
  for (const fragment of fragments) {
    const index = text.indexOf(fragment);
    expect(index, fragment).toBeGreaterThan(-1);
    expect(index, fragment).toBeGreaterThan(previous);
    previous = index;
  }
}

describe('architect guidance snapshots', () => {
  test.each([
    ['CLI planner', { nativeIntegration: false, recipientRole: 'planner', cli: 'chatroom' }],
    ['native planner', { nativeIntegration: true, recipientRole: 'planner', cli: 'chatroom' }],
    ['CLI solo', { nativeIntegration: false, recipientRole: 'solo', cli: 'chatroom' }],
    ['native solo', { nativeIntegration: true, recipientRole: 'solo', cli: 'chatroom' }],
  ] as const)('%s renders the complete operating model', (_variant, params) => {
    const guidance = getArchitectGuidance(params);

    expect(guidance).toMatchSnapshot();
  });

  test('opens as an advisory role that hands back one recommendation', () => {
    const guidance = getArchitectGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expectFragmentsInOrder(guidance, [
      '## Architect Operating Model',
      'You are the architect. Your work is advisory. Hand back one recommendation and stop. The entry point owns implementation and delegation.',
    ]);
  });

  test('classifies the task before designing, using the four literal task kinds', () => {
    const guidance = getArchitectGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expectFragmentsInOrder(guidance, [
      'Before writing the design, classify the task from the request and repository evidence. The classes are a narrow bug fix in understood code',
      'a bug or small change blocked by a foundational weakness',
      'a contract/API/schema change',
      'The final class is a large or ambiguous change. Cite the evidence for the classification.',
    ]);
  });

  test('chooses exactly one evidence-backed recommendation from three options', () => {
    const guidance = getArchitectGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expectFragmentsInOrder(guidance, [
      'Choose exactly one evidence-backed recommendation.',
      '**Minimal fix** is the default for a narrow bug fix.',
      '**Refactor-first** applies when a specific weakness',
      'Defer that recommendation until the refactor is verified.',
      '**Full design** applies when a contract/API/schema change or a large or ambiguous task',
    ]);
  });

  test('decides in-scope technical questions and leaves product scope to the entry point', () => {
    const guidance = getArchitectGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expectFragmentsInOrder(guidance, [
      'Complete the design checklist for the recommended work. Decide the in-scope technical questions and cite the repository evidence.',
      'Leave undecided product scope to the entry point.',
    ]);
  });

  test('surfaces the scope/risk trade-off for the entry point to decide', () => {
    const guidance = getArchitectGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expectFragmentsInOrder(guidance, [
      'Surface a material scope/risk trade-off for the entry point to decide when a smaller or lower-assurance change meets the request.',
      'Describe its cost and risk as part of the baseline. Deliver one design.',
    ]);
  });

  test('escalates ambiguous requests and every destructive-risk example by criteria', () => {
    const guidance = getArchitectGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expectFragmentsInOrder(guidance, [
      'Use `## Escalation items for the user` for an ambiguous or insufficient request no specialist can settle from the available evidence',
      'or a decision involving deletion',
      'data loss',
      'irreversible migration',
      'an externally visible or production-affecting action',
      'or spending money. Send the item to the entry point for routing.',
    ]);
  });

  test('publishes the design before handing back to the resolved entry point with its citation', () => {
    const guidance = getArchitectGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expectFragmentsInOrder(guidance, [
      'Publish this as your `design` document BEFORE you run `handoff`',
      'Hand back to `planner` with the short body',
      'chatroom handoff --chatroom-id="<chatroom-id>" --role="architect" --next-role="planner"',
      'cite the design as `<documentId>@<version>`',
    ]);
    expect(guidance).not.toContain('{ENTRY_POINT_ROLE}');
    expect(guidance).not.toContain('{SESSION_CONTINUITY}');
  });

  test('does not retain the unconditional design or open-question language', () => {
    const guidance = getArchitectGuidance({
      nativeIntegration: false,
      recipientRole: 'planner',
      cli: 'chatroom',
    });

    expect(guidance).not.toContain('Produce exactly one recommended, evidence-backed design');
    expect(guidance).not.toContain('Decide every open technical decision');
    expect(guidance).not.toContain('Analyze concurrent writers and races');
    expect(guidance).not.toMatch(/never hand[^.]*list/i);
  });
});
