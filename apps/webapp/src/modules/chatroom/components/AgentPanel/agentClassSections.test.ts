import { describe, expect, it } from 'vitest';

import { deriveAgentClassSections } from './agentClassSections';
import type { AgentStatus } from '../../hooks/useAgentStatuses';

const DUO = [
  'planner',
  'builder',
  'product-manager',
  'architect',
  'prompt-engineer',
  'researcher',
  'triage',
  'reviewer',
  'uiux-engineer',
  'game-asset-designer',
  'verifier',
];
const SOLO = [
  'solo',
  'product-manager',
  'architect',
  'prompt-engineer',
  'triage',
  'uiux-engineer',
  'verifier',
];
const TRIO = [
  'coordinator',
  'specifier',
  'builder',
  'product-manager',
  'architect',
  'prompt-engineer',
  'researcher',
  'triage',
  'reviewer',
  'uiux-engineer',
  'game-asset-designer',
  'verifier',
];

/** One derived status row, shaped like `useAgentStatuses` output. */
function status(role: string, overrides: Partial<AgentStatus> = {}): AgentStatus {
  return {
    role,
    online: false,
    lastSeenAt: null,
    statusLabel: 'OFFLINE',
    statusVariant: 'offline',
    isWorking: false,
    hasAssignedTask: false,
    ...overrides,
  };
}

const sections = (
  roles: readonly string[],
  overrides: Partial<Parameters<typeof deriveAgentClassSections>[0]> = {}
) =>
  deriveAgentClassSections({
    roles,
    agentStatuses: [],
    isLoadingStatuses: false,
    previewLimit: 3,
    ...overrides,
  });

describe('deriveAgentClassSections', () => {
  it('groups duo into five class sections in class order', () => {
    expect(
      sections(DUO).map((section) => [
        section.key,
        section.permanentRoles,
        section.ephemeral.memberRoles,
      ])
    ).toEqual([
      ['coordination', ['planner'], []],
      ['exploration', [], ['researcher', 'triage']],
      ['planning', [], ['product-manager', 'architect', 'uiux-engineer']],
      ['review', [], ['reviewer', 'verifier']],
      ['work', ['builder'], ['prompt-engineer', 'game-asset-designer']],
    ]);
  });

  it('omits empty class groups', () => {
    expect(sections(SOLO).map((section) => section.key)).toEqual([
      'exploration',
      'planning',
      'review',
      'work',
    ]);
  });

  it('lists every role exactly once across rows and disclosures', () => {
    for (const roles of [DUO, SOLO, TRIO]) {
      const rendered = sections(roles).flatMap((section) => [
        ...section.permanentRoles,
        ...section.ephemeral.memberRoles,
        ...section.ephemeral.outsideRoles,
      ]);
      expect(rendered.slice().sort()).toEqual([...roles].sort());
    }
  });

  it('buckets custom roles last as unclassified', () => {
    const result = sections(['analyst', 'builder', 'tester']);
    expect(result.at(-1)).toMatchObject({
      key: 'unclassified',
      label: 'Unclassified',
      permanentRoles: ['analyst', 'tester'],
    });
  });

  it('caps permanent rows per class and reports the hidden count', () => {
    const unclassified = sections(['analyst', 'tester', 'auditor', 'docsmith', 'builder']).find(
      (section) => section.key === 'unclassified'
    );
    expect(unclassified).toMatchObject({
      permanentRoles: ['analyst', 'tester', 'auditor'],
      hiddenPermanentCount: 1,
    });
  });

  it('moves an assigned role out of the disclosure, inside its own class', () => {
    const planning = sections(DUO, {
      agentStatuses: [
        status('architect', {
          online: true,
          statusVariant: 'working',
          statusLabel: 'WORKING',
          isWorking: true,
          hasAssignedTask: true,
        }),
      ],
    }).find((section) => section.key === 'planning');
    expect(planning?.ephemeral.memberRoles).toEqual(['product-manager', 'uiux-engineer']);
    expect(planning?.ephemeral.outsideRoles).toEqual(['architect']);
  });

  it('passes the loading contract through per class', () => {
    const result = sections(DUO, { isLoadingStatuses: true });
    expect(result).toHaveLength(5);
    for (const section of result) {
      expect(section.ephemeral.counts).toBeNull();
      expect(section.ephemeral.outsideRoles).toEqual([]);
    }
  });
});
