/**
 * Resolver compatibility + contract reciprocity tests for the role-owned
 * handoff template catalogs.
 */

import { describe, expect, test } from 'vitest';

import { validateRoleHandoffContracts } from './contracts';
import type { RoleHandoffContract } from './contracts';
import {
  getEnforcedHandoffTargets,
  getHandoffTemplate,
  getReplyHandoffTemplatePair,
  listHandoffTemplatePairs,
  renderHandoffTemplate,
  resolveHandoffTemplateSelection,
  type HandoffTemplatePair,
  type HandoffTemplateQuery,
} from './index';
import { HandoffTemplatePairError, type HandoffTemplatePairErrorCode } from './pair';
import { getHandoffRecipientVisibilityCallout } from '../../native/handoff-visibility';
import { getBuilderPlannerCodeTemplate } from '../../teams/duo/handoff-templates/builder-planner-code';
import { getPlannerBuilderCodeTemplate } from '../../teams/duo/handoff-templates/planner-builder-code';
import { getPlannerUserCodeTemplate } from '../../teams/duo/handoff-templates/planner-user-code';
import { getSoloUserCodeTemplate } from '../../teams/solo/handoff-templates/solo-user-code';
import { getHandoffTemplateTitleLine } from '../../utils/handoff-section-guidance';
import { pairCarriesGroundingReference, getGroundingReferenceBlock } from '../grounding/reference';

const duoQuery = (fromRole: string, toRole: string): HandoffTemplateQuery => ({
  teamId: 'duo',
  fromRole,
  toRole,
});

/**
 * Compose the rendered template the way the pair resolver does: recipient
 * callout, pair title line, then the getter body, then the grounding reference
 * when the pair carries one. Keeps "exact prose" assertions meaningful now that
 * getters return body text only.
 */
function composePairTemplate(
  pair: { teamId: string; fromRole: string; toRole: string },
  body: string
): string {
  const grounding = pairCarriesGroundingReference(pair)
    ? getGroundingReferenceBlock({ toRole: pair.toRole })
    : null;
  return [
    getHandoffRecipientVisibilityCallout(pair.toRole),
    getHandoffTemplateTitleLine(pair),
    body,
    ...(grounding ? [grounding] : []),
  ].join('\n\n');
}

function expectPairError(
  fn: () => unknown,
  code: HandoffTemplatePairErrorCode
): HandoffTemplatePairError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HandoffTemplatePairError);
    expect((error as HandoffTemplatePairError).code).toBe(code);
    return error as HandoffTemplatePairError;
  }
  throw new Error(`expected HandoffTemplatePairError(${code})`);
}

describe('getHandoffTemplate — role-owned catalog compatibility', () => {
  test('resolves every renderable permanent duo pair to its exact prose', () => {
    expect(getHandoffTemplate(duoQuery('planner', 'builder'))).toBe(
      composePairTemplate(
        { teamId: 'duo', fromRole: 'planner', toRole: 'builder' },
        getPlannerBuilderCodeTemplate(duoQuery('planner', 'builder'))
      )
    );
    expect(getHandoffTemplate(duoQuery('builder', 'planner'))).toBe(
      composePairTemplate(
        { teamId: 'duo', fromRole: 'builder', toRole: 'planner' },
        getBuilderPlannerCodeTemplate({ ...duoQuery('builder', 'planner'), role: 'builder' })
      )
    );
    expect(getHandoffTemplate(duoQuery('planner', 'user'))).toBe(
      composePairTemplate(
        { teamId: 'duo', fromRole: 'planner', toRole: 'user' },
        getPlannerUserCodeTemplate({ role: 'planner' })
      )
    );
  });

  test('resolves the permanent solo pair', () => {
    expect(getHandoffTemplate({ teamId: 'solo', fromRole: 'solo', toRole: 'user' })).toBe(
      composePairTemplate(
        { teamId: 'solo', fromRole: 'solo', toRole: 'user' },
        getSoloUserCodeTemplate({ role: 'solo' })
      )
    );
  });

  test('resolves architect and UI/UX pairs for duo and solo', () => {
    expect(getHandoffTemplate(duoQuery('planner', 'architect'))).toMatch(/## Request and evidence/);
    expect(getHandoffTemplate(duoQuery('architect', 'planner'))).toMatch(
      /## Task classification and recommendation/
    );
    expect(getHandoffTemplate(duoQuery('planner', 'uiux-engineer'))).toMatch(
      /complete user flows|responsive details/i
    );
    expect(getHandoffTemplate(duoQuery('uiux-engineer', 'planner'))).toMatch(/UI\/UX/i);
    expect(getHandoffTemplate({ teamId: 'solo', fromRole: 'solo', toRole: 'architect' })).toMatch(
      /## Request and evidence/
    );
    expect(getHandoffTemplate({ teamId: 'solo', fromRole: 'architect', toRole: 'solo' })).toMatch(
      /## Task classification and recommendation/
    );
    expect(
      getHandoffTemplate({ teamId: 'solo', fromRole: 'solo', toRole: 'uiux-engineer' })
    ).toMatch(/complete user flows|responsive details/i);
    expect(
      getHandoffTemplate({ teamId: 'solo', fromRole: 'uiux-engineer', toRole: 'solo' })
    ).toMatch(/UI\/UX/i);
  });

  test('configured ephemeral role pairs use the generic fallback', () => {
    expect(getHandoffTemplate(duoQuery('enhancer', 'planner'))).toBeNull();
    expect(getHandoffTemplate(duoQuery('planner', 'enhancer'))).toBeNull();
    expect(getHandoffTemplate({ teamId: 'solo', fromRole: 'solo', toRole: 'enhancer' })).toBeNull();
    expect(getHandoffTemplate({ teamId: 'solo', fromRole: 'enhancer', toRole: 'solo' })).toBeNull();
  });

  test('role names are case-insensitive for fromRole and toRole', () => {
    expect(getHandoffTemplate(duoQuery('Planner', 'BUILDER'))).toBe(
      composePairTemplate(
        { teamId: 'duo', fromRole: 'planner', toRole: 'builder' },
        getPlannerBuilderCodeTemplate(duoQuery('planner', 'builder'))
      )
    );
    expect(getHandoffTemplate(duoQuery('planner', 'USER'))).toBe(
      composePairTemplate(
        { teamId: 'duo', fromRole: 'planner', toRole: 'user' },
        getPlannerUserCodeTemplate({ role: 'planner' })
      )
    );
  });

  test('unknown pairs remain null', () => {
    expect(getHandoffTemplate(duoQuery('builder', 'user'))).toBeNull();
    expect(getHandoffTemplate(duoQuery('planner', 'designer'))).toBeNull();
    expect(getHandoffTemplate(duoQuery('solo', 'builder'))).toBeNull();
    expect(getHandoffTemplate({ teamId: 'tri', fromRole: 'planner', toRole: 'user' })).toBeNull();
  });
});

describe('listHandoffTemplatePairs', () => {
  test('lists the 21 duo pairs in contract order', () => {
    expect(listHandoffTemplatePairs('duo')).toEqual([
      { teamId: 'duo', fromRole: 'planner', toRole: 'user' },
      { teamId: 'duo', fromRole: 'planner', toRole: 'builder' },
      { teamId: 'duo', fromRole: 'planner', toRole: 'architect' },
      { teamId: 'duo', fromRole: 'planner', toRole: 'prompt-engineer' },
      { teamId: 'duo', fromRole: 'planner', toRole: 'product-manager' },
      { teamId: 'duo', fromRole: 'planner', toRole: 'uiux-engineer' },
      { teamId: 'duo', fromRole: 'planner', toRole: 'triage' },
      { teamId: 'duo', fromRole: 'planner', toRole: 'researcher' },
      { teamId: 'duo', fromRole: 'planner', toRole: 'reviewer' },
      { teamId: 'duo', fromRole: 'planner', toRole: 'game-asset-designer' },
      { teamId: 'duo', fromRole: 'planner', toRole: 'verifier' },
      { teamId: 'duo', fromRole: 'builder', toRole: 'planner' },
      { teamId: 'duo', fromRole: 'architect', toRole: 'planner' },
      { teamId: 'duo', fromRole: 'prompt-engineer', toRole: 'planner' },
      { teamId: 'duo', fromRole: 'product-manager', toRole: 'planner' },
      { teamId: 'duo', fromRole: 'researcher', toRole: 'planner' },
      { teamId: 'duo', fromRole: 'reviewer', toRole: 'planner' },
      { teamId: 'duo', fromRole: 'uiux-engineer', toRole: 'planner' },
      { teamId: 'duo', fromRole: 'game-asset-designer', toRole: 'planner' },
      { teamId: 'duo', fromRole: 'triage', toRole: 'planner' },
      { teamId: 'duo', fromRole: 'verifier', toRole: 'planner' },
    ]);
  });

  test('lists the 13 solo pairs in contract order', () => {
    expect(listHandoffTemplatePairs('solo')).toEqual([
      { teamId: 'solo', fromRole: 'solo', toRole: 'user' },
      { teamId: 'solo', fromRole: 'solo', toRole: 'architect' },
      { teamId: 'solo', fromRole: 'solo', toRole: 'prompt-engineer' },
      { teamId: 'solo', fromRole: 'solo', toRole: 'product-manager' },
      { teamId: 'solo', fromRole: 'solo', toRole: 'uiux-engineer' },
      { teamId: 'solo', fromRole: 'solo', toRole: 'triage' },
      { teamId: 'solo', fromRole: 'solo', toRole: 'verifier' },
      { teamId: 'solo', fromRole: 'architect', toRole: 'solo' },
      { teamId: 'solo', fromRole: 'prompt-engineer', toRole: 'solo' },
      { teamId: 'solo', fromRole: 'product-manager', toRole: 'solo' },
      { teamId: 'solo', fromRole: 'uiux-engineer', toRole: 'solo' },
      { teamId: 'solo', fromRole: 'triage', toRole: 'solo' },
      { teamId: 'solo', fromRole: 'verifier', toRole: 'solo' },
    ]);
  });

  test('filters by fromRole and returns [] for unknown teams/roles', () => {
    expect(listHandoffTemplatePairs('duo', 'builder')).toEqual([
      { teamId: 'duo', fromRole: 'builder', toRole: 'planner' },
    ]);
    expect(listHandoffTemplatePairs('tri')).toEqual([]);
    expect(listHandoffTemplatePairs('duo', 'user')).toEqual([]);
    expect(listHandoffTemplatePairs('duo', 'nobody')).toEqual([]);
  });

  test('every listed pair renders a non-null template', () => {
    for (const pair of [...listHandoffTemplatePairs('duo'), ...listHandoffTemplatePairs('solo')]) {
      expect(renderHandoffTemplate(pair)).toMatch(/\S/);
    }
  });
});

describe('renderHandoffTemplate — callout and pair-title invariants', () => {
  const ALL_PAIRS = [
    ...listHandoffTemplatePairs('duo'),
    ...listHandoffTemplatePairs('solo'),
  ] as const;

  test('covers every permanent pair (21 duo + 13 solo)', () => {
    expect(ALL_PAIRS).toHaveLength(34);
  });

  for (const pair of ALL_PAIRS) {
    const label = `${pair.teamId}:${pair.fromRole}->${pair.toRole}`;

    test(`${label} starts with the callout then exactly one pair title line`, () => {
      const template = renderHandoffTemplate(pair);
      expect(template).not.toBeNull();
      const rendered = template as string;

      expect(
        rendered.startsWith(
          `${getHandoffRecipientVisibilityCallout(pair.toRole)}\n\n${getHandoffTemplateTitleLine(pair)}`
        )
      ).toBe(true);

      // Exactly one title line: the resolver's. Getters no longer emit their own.
      expect(rendered.match(/^Handoff template `/gm) ?? []).toHaveLength(1);
      expect(rendered).not.toContain('Handoff template for');
      expect(rendered).not.toContain('<entry-point-role>');
    });

    test(`${label} embeds only pair-scoped handoff commands`, () => {
      const rendered = renderHandoffTemplate(pair) as string;
      const matches = [...rendered.matchAll(/--role="([^"]+)" --next-role="([^"]+)"/g)];

      for (const match of matches) {
        const [, from, to] = match;
        // A template only ever instructs one of its two roles to send. Reports
        // additionally embed a sender-scoped command to a later target (verifier).
        expect([pair.fromRole, pair.toRole], `${label} command ${from} → ${to}`).toContain(from);
        if (to === pair.toRole) {
          expect(from, `${label} addressed send command ${from} → ${to}`).toBe(pair.fromRole);
        }
      }
    });
  }

  test('delegation brief and user report are distinct for duo planner → {builder,user}', () => {
    const delegation = renderHandoffTemplate({
      teamId: 'duo',
      fromRole: 'planner',
      toRole: 'builder',
    }) as string;
    const report = renderHandoffTemplate({
      teamId: 'duo',
      fromRole: 'planner',
      toRole: 'user',
    }) as string;

    expect(delegation).toContain('Delegation Brief');
    expect(delegation).not.toContain('Template Disclosure Confirmation');
    expect(report).toContain('Template Disclosure Confirmation');
    expect(report).not.toContain('Delegation Brief');
  });
});

describe('renderHandoffTemplate — grounding reference coverage', () => {
  const ALL_TEAM_PAIRS = [
    ...listHandoffTemplatePairs('trio'),
    ...listHandoffTemplatePairs('duo'),
    ...listHandoffTemplatePairs('solo'),
  ] as const;

  for (const pair of ALL_TEAM_PAIRS) {
    const label = `${pair.teamId}:${pair.fromRole}->${pair.toRole}`;

    for (const conversationMode of ['chat', 'code'] as const) {
      test(`${label}@${conversationMode} carries the reference only on carrier pairs`, () => {
        const rendered = renderHandoffTemplate(pair, {
          chatroomId: 'chat-1',
          conversationMode,
        });
        if (rendered === null) return;

        const carries = pairCarriesGroundingReference(pair);
        expect(rendered.includes('## Grounding'), label).toBe(carries);
        if (carries) {
          expect(rendered).toContain('chatroom grounding read');
          expect(rendered).toContain(`--role="${pair.toRole}"`);
          expect(rendered).toContain('It records factual observations from an earlier pass.');
        }
      });
    }
  }
});

describe('resolveHandoffTemplateSelection — pair normalization and precedence', () => {
  test('normalizes an explicit pair and prefers explicit flags over legacy ones', () => {
    expect(
      resolveHandoffTemplateSelection(
        {
          from: ' Planner ',
          to: 'BUILDER',
          mode: 'chat',
          teamId: 'DUO',
          legacyRole: 'x',
          legacyNextRole: 'y',
        },
        'view-template'
      )
    ).toEqual({
      pair: { teamId: 'duo', fromRole: 'planner', toRole: 'builder' },
      mode: 'chat',
    });
  });

  test('throws MISSING_PAIR with the missing flag list', () => {
    expect(
      expectPairError(
        () => resolveHandoffTemplateSelection({ teamId: 'duo' }, 'view-template'),
        'MISSING_PAIR'
      ).message
    ).toContain('(missing: --from, --to).');
    expect(
      expectPairError(
        () => resolveHandoffTemplateSelection({ to: 'builder', teamId: 'duo' }, 'view-template'),
        'MISSING_PAIR'
      ).message
    ).toContain('(missing: --from).');
    expect(
      expectPairError(
        () => resolveHandoffTemplateSelection({ from: 'planner', teamId: 'duo' }, 'view-template'),
        'MISSING_PAIR'
      ).message
    ).toContain('(missing: --to).');
  });

  test('throws LEGACY_ROLE_FLAGS for legacy role flags', () => {
    expect(
      expectPairError(
        () =>
          resolveHandoffTemplateSelection(
            { legacyRole: 'planner', teamId: 'duo' },
            'view-template'
          ),
        'LEGACY_ROLE_FLAGS'
      ).message
    ).toContain('no longer accepts --role/--next-role');
    expectPairError(
      () =>
        resolveHandoffTemplateSelection(
          { legacyNextRole: 'builder', teamId: 'duo' },
          'view-template'
        ),
      'LEGACY_ROLE_FLAGS'
    );
    expectPairError(
      () =>
        resolveHandoffTemplateSelection(
          { legacyRole: 'planner', legacyNextRole: 'builder', teamId: 'duo' },
          'view-template'
        ),
      'LEGACY_ROLE_FLAGS'
    );
  });

  test('throws UNKNOWN_TEAM, UNKNOWN_FROM_ROLE, and UNKNOWN_PAIR in precedence order', () => {
    const unknownTeam = expectPairError(
      () =>
        resolveHandoffTemplateSelection(
          { from: 'planner', to: 'user', mode: 'chat', teamId: 'tri' },
          'view-template'
        ),
      'UNKNOWN_TEAM'
    );
    expect(unknownTeam.message).toBe('Unknown team "tri". Known teams: duo, solo, trio.');

    const unknownFrom = expectPairError(
      () =>
        resolveHandoffTemplateSelection(
          { from: 'user', to: 'planner', mode: 'chat', teamId: 'duo' },
          'view-template'
        ),
      'UNKNOWN_FROM_ROLE'
    );
    expect(unknownFrom.message).toContain('Role "user" has no handoff templates in team "duo".');

    const unknownPair = expectPairError(
      () =>
        resolveHandoffTemplateSelection(
          { from: 'planner', to: 'solo', mode: 'chat', teamId: 'duo' },
          'view-template'
        ),
      'UNKNOWN_PAIR'
    );
    expect(unknownPair.message).toContain(
      'No handoff template for "planner" → "solo" in team "duo".'
    );
  });
});

describe('resolveHandoffTemplateSelection', () => {
  test('returns the normalized pair plus the resolved mode', () => {
    expect(
      resolveHandoffTemplateSelection(
        { from: ' Planner ', to: 'USER', mode: ' CODE ', teamId: 'DUO' },
        'view-template'
      )
    ).toEqual({
      pair: { teamId: 'duo', fromRole: 'planner', toRole: 'user' },
      mode: 'code',
    });
  });

  test('throws MISSING_MODE when the pair resolves but --mode is absent', () => {
    expect(
      expectPairError(
        () =>
          resolveHandoffTemplateSelection(
            { from: 'planner', to: 'user', teamId: 'duo' },
            'view-template'
          ),
        'MISSING_MODE'
      ).message
    ).toContain('requires --mode (missing: --mode).');
  });

  test('throws UNKNOWN_MODE for a mode outside the canonical set', () => {
    expect(
      expectPairError(
        () =>
          resolveHandoffTemplateSelection(
            { from: 'planner', to: 'user', mode: 'bogus', teamId: 'duo' },
            'view-template'
          ),
        'UNKNOWN_MODE'
      ).message
    ).toBe('Unknown mode "bogus". Valid modes: chat, code.');
  });

  test('pair errors keep precedence over a missing or unknown mode', () => {
    expectPairError(
      () => resolveHandoffTemplateSelection({ teamId: 'duo' }, 'view-template'),
      'MISSING_PAIR'
    );
    expectPairError(
      () =>
        resolveHandoffTemplateSelection(
          { legacyRole: 'planner', legacyNextRole: 'builder', teamId: 'duo' },
          'view-template'
        ),
      'LEGACY_ROLE_FLAGS'
    );
    expectPairError(
      () =>
        resolveHandoffTemplateSelection(
          { from: 'planner', to: 'user', mode: 'bogus', teamId: 'tri' },
          'view-template'
        ),
      'UNKNOWN_TEAM'
    );
  });
});

describe('trio handoff graph', () => {
  test('specifier and builder return only to their contract targets', () => {
    expect(listHandoffTemplatePairs('trio', 'specifier').map((p) => p.toRole)).toEqual([
      'coordinator',
      'builder',
    ]);
    expect(listHandoffTemplatePairs('trio', 'builder').map((p) => p.toRole)).toEqual(['specifier']);
  });

  test('the prompt engineer returns only to the coordinator', () => {
    expect(listHandoffTemplatePairs('trio', 'prompt-engineer')).toEqual([
      { teamId: 'trio', fromRole: 'prompt-engineer', toRole: 'coordinator' },
    ]);
  });

  test('the coordinator never hands off to builder', () => {
    expect(listHandoffTemplatePairs('trio', 'coordinator').map((p) => p.toRole)).not.toContain(
      'builder'
    );
  });

  test('rejects pairs outside the trio graph with UNKNOWN_PAIR', () => {
    expectPairError(
      () =>
        resolveHandoffTemplateSelection(
          { from: 'specifier', to: 'user', mode: 'code', teamId: 'trio' },
          'view-template'
        ),
      'UNKNOWN_PAIR'
    );
    expectPairError(
      () =>
        resolveHandoffTemplateSelection(
          { from: 'builder', to: 'coordinator', mode: 'code', teamId: 'trio' },
          'view-template'
        ),
      'UNKNOWN_PAIR'
    );
    expectPairError(
      () =>
        resolveHandoffTemplateSelection(
          { from: 'prompt-engineer', to: 'builder', mode: 'code', teamId: 'trio' },
          'view-template'
        ),
      'UNKNOWN_PAIR'
    );
  });

  test('rejects a role that is not a trio member', () => {
    expectPairError(
      () =>
        resolveHandoffTemplateSelection(
          { from: 'planner', to: 'builder', mode: 'code', teamId: 'trio' },
          'view-template'
        ),
      'UNKNOWN_FROM_ROLE'
    );
  });

  test('rejects an unknown team and names every known team', () => {
    const error = expectPairError(
      () =>
        resolveHandoffTemplateSelection(
          { from: 'coordinator', to: 'specifier', mode: 'code', teamId: 'quartet' },
          'view-template'
        ),
      'UNKNOWN_TEAM'
    );
    expect(error.message).toContain('duo, solo, trio');
  });
});

describe('getEnforcedHandoffTargets', () => {
  test('returns contract targets in returnsTo order for enforced teams', () => {
    expect(getEnforcedHandoffTargets('trio', 'specifier')).toEqual(['coordinator', 'builder']);
    expect(getEnforcedHandoffTargets('trio@1', 'Builder')).toEqual(['specifier']);
    expect(getEnforcedHandoffTargets('trio', 'prompt-engineer')).toEqual(['coordinator']);
  });

  test('returns null for advisory teams, non-members, and unknown teams', () => {
    expect(getEnforcedHandoffTargets('duo', 'builder')).toBeNull();
    expect(getEnforcedHandoffTargets('trio', 'planner')).toBeNull();
    expect(getEnforcedHandoffTargets('custom', 'x')).toBeNull();
  });
});

describe('getReplyHandoffTemplatePair', () => {
  const duo = (fromRole: string, toRole: string): HandoffTemplatePair => ({
    teamId: 'duo',
    fromRole,
    toRole,
  });

  test('builder→planner replies with planner→builder and vice versa', () => {
    expect(getReplyHandoffTemplatePair(duo('builder', 'planner'))).toEqual(
      duo('planner', 'builder')
    );
    expect(getReplyHandoffTemplatePair(duo('planner', 'builder'))).toEqual(
      duo('builder', 'planner')
    );
  });

  test('terminal user targets have no reply pair', () => {
    expect(getReplyHandoffTemplatePair(duo('planner', 'user'))).toBeNull();
  });
});

describe('getHandoffTemplate — pair resolver facade', () => {
  test('returns null for unknown team/pair and non-null for valid pairs', () => {
    expect(getHandoffTemplate({ teamId: 'tri', fromRole: 'planner', toRole: 'user' })).toBeNull();
    expect(getHandoffTemplate(duoQuery('user', 'planner'))).toBeNull();
    expect(getHandoffTemplate(duoQuery('planner', 'solo'))).toBeNull();
    expect(getHandoffTemplate(duoQuery('planner', 'builder'))).toBe(
      composePairTemplate(
        { teamId: 'duo', fromRole: 'planner', toRole: 'builder' },
        getPlannerBuilderCodeTemplate(duoQuery('planner', 'builder'))
      )
    );
  });
});

describe('validateRoleHandoffContracts', () => {
  test('accepts a valid reciprocal duo-style catalog', () => {
    const contracts: readonly RoleHandoffContract[] = [
      {
        role: 'planner',
        receivesFrom: ['user', 'builder'],
        returnsTo: ['builder', 'user'],
        outboundTemplates: { builder: () => 'b', user: () => 'u' },
      },
      {
        role: 'builder',
        receivesFrom: ['planner'],
        returnsTo: ['planner'],
        outboundTemplates: { planner: () => 'p' },
      },
    ];
    expect(() => validateRoleHandoffContracts(contracts)).not.toThrow();
  });

  test('rejects an outbound target that is neither user nor a catalog role', () => {
    const contracts: readonly RoleHandoffContract[] = [
      {
        role: 'planner',
        receivesFrom: [],
        returnsTo: ['builder'],
        outboundTemplates: { builder: () => 'b' },
      },
    ];
    expect(() => validateRoleHandoffContracts(contracts)).toThrow(
      /neither 'user' nor a role listed in the catalogue/i
    );
  });

  test('rejects a missing reciprocal receivesFrom declaration with a descriptive message', () => {
    const contracts: readonly RoleHandoffContract[] = [
      {
        role: 'planner',
        receivesFrom: [],
        returnsTo: ['builder', 'user'],
        outboundTemplates: { builder: () => 'b', user: () => 'u' },
      },
      {
        role: 'builder',
        receivesFrom: [], // missing reciprocal declaration for planner
        returnsTo: ['planner'],
        outboundTemplates: { planner: () => 'p' },
      },
    ];
    expect(() => validateRoleHandoffContracts(contracts)).toThrow(/Reciprocity failure/i);
    expect(() => validateRoleHandoffContracts(contracts)).toThrow(/does not declare "planner"/i);
  });

  test('rejects duplicate role contracts', () => {
    const duplicate: readonly RoleHandoffContract[] = [
      {
        role: 'planner',
        receivesFrom: [],
        returnsTo: ['user'],
        outboundTemplates: { user: () => 'u' },
      },
      {
        role: 'Planner',
        receivesFrom: [],
        returnsTo: ['user'],
        outboundTemplates: { user: () => 'u' },
      },
    ];
    expect(() => validateRoleHandoffContracts(duplicate)).toThrow(
      /Duplicate role handoff contract/i
    );
  });
});
