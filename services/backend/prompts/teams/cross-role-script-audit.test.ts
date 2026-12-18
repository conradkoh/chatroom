import { describe, expect, test } from 'vitest';

import {
  auditCrossRoleScript,
  collectCrossRoleAuditInput,
  RECIPIENT_CONTEXT_EXPECTATIONS,
  type CrossRoleAuditInput,
  type CrossRoleViolationKind,
  type RenderedHandoffTemplate,
} from './cross-role-script-audit';
import {
  GROUNDING_REFERENCE_HEADING,
  type GroundingReferencePair,
} from '../cli/grounding/reference';

/**
 * Independent spec: every entry-point delegation to a non-user recipient, plus
 * trio `specifier` → `builder`. Hard-coded from the role-handoff contract and
 * deliberately not derived from `pairCarriesGroundingReference`, so a wrong
 * production predicate fails here.
 */
const GROUNDING_REFERENCE_PAIRS: readonly GroundingReferencePair[] = [
  // duo: planner is the entry point.
  { teamId: 'duo', fromRole: 'planner', toRole: 'builder' },
  { teamId: 'duo', fromRole: 'planner', toRole: 'architect' },
  { teamId: 'duo', fromRole: 'planner', toRole: 'prompt-engineer' },
  { teamId: 'duo', fromRole: 'planner', toRole: 'product-manager' },
  { teamId: 'duo', fromRole: 'planner', toRole: 'uiux-engineer' },
  { teamId: 'duo', fromRole: 'planner', toRole: 'triage' },
  { teamId: 'duo', fromRole: 'planner', toRole: 'researcher' },
  { teamId: 'duo', fromRole: 'planner', toRole: 'reviewer' },
  // solo: solo is the entry point.
  { teamId: 'solo', fromRole: 'solo', toRole: 'architect' },
  { teamId: 'solo', fromRole: 'solo', toRole: 'prompt-engineer' },
  { teamId: 'solo', fromRole: 'solo', toRole: 'product-manager' },
  { teamId: 'solo', fromRole: 'solo', toRole: 'uiux-engineer' },
  { teamId: 'solo', fromRole: 'solo', toRole: 'triage' },
  { teamId: 'solo', fromRole: 'solo', toRole: 'reviewer' },
  // trio: coordinator is the entry point; specifier → builder is the extra edge.
  { teamId: 'trio', fromRole: 'coordinator', toRole: 'specifier' },
  { teamId: 'trio', fromRole: 'coordinator', toRole: 'architect' },
  { teamId: 'trio', fromRole: 'coordinator', toRole: 'prompt-engineer' },
  { teamId: 'trio', fromRole: 'coordinator', toRole: 'product-manager' },
  { teamId: 'trio', fromRole: 'coordinator', toRole: 'uiux-engineer' },
  { teamId: 'trio', fromRole: 'coordinator', toRole: 'triage' },
  { teamId: 'trio', fromRole: 'coordinator', toRole: 'researcher' },
  { teamId: 'trio', fromRole: 'coordinator', toRole: 'reviewer' },
  { teamId: 'trio', fromRole: 'specifier', toRole: 'builder' },
  // trio-v2: coordinator is the entry point; prime → refine is the extra edge.
  { teamId: 'trio-v2', fromRole: 'coordinator', toRole: 'prime' },
  { teamId: 'trio-v2', fromRole: 'coordinator', toRole: 'refine' },
  { teamId: 'trio-v2', fromRole: 'coordinator', toRole: 'architect' },
  { teamId: 'trio-v2', fromRole: 'coordinator', toRole: 'prompt-engineer' },
  { teamId: 'trio-v2', fromRole: 'coordinator', toRole: 'product-manager' },
  { teamId: 'trio-v2', fromRole: 'coordinator', toRole: 'uiux-engineer' },
  { teamId: 'trio-v2', fromRole: 'coordinator', toRole: 'triage' },
  { teamId: 'trio-v2', fromRole: 'coordinator', toRole: 'researcher' },
  { teamId: 'trio-v2', fromRole: 'coordinator', toRole: 'reviewer' },
  { teamId: 'trio-v2', fromRole: 'prime', toRole: 'refine' },
];

function collectedInput(): CrossRoleAuditInput {
  return { ...collectCrossRoleAuditInput(), groundingReferencePairs: GROUNDING_REFERENCE_PAIRS };
}

function withTemplate(
  input: CrossRoleAuditInput,
  matches: (template: RenderedHandoffTemplate) => boolean,
  mutate: (template: RenderedHandoffTemplate) => RenderedHandoffTemplate
): CrossRoleAuditInput {
  return {
    ...input,
    templates: input.templates.map((template) => (matches(template) ? mutate(template) : template)),
  };
}

function violationFor(input: CrossRoleAuditInput, pair: string, kind: CrossRoleViolationKind) {
  return auditCrossRoleScript(input).find(
    (violation) => violation.pair === pair && violation.kind === kind
  );
}

function renderedTemplateText(
  input: CrossRoleAuditInput,
  teamId: string,
  fromRole: string,
  toRole: string
): string {
  const template = input.templates.find(
    (candidate) =>
      candidate.teamId === teamId && candidate.fromRole === fromRole && candidate.toRole === toRole
  );
  if (!template) {
    throw new Error(`no rendered template for ${teamId}: ${fromRole} → ${toRole}`);
  }
  return template.text;
}

/** Entry point that delegates to the prompt engineer, and the team it belongs to. */
const PROMPT_ENGINEER_ENTRY_ROUTES = [
  { teamId: 'trio-v2', entryRole: 'coordinator' },
  { teamId: 'trio', entryRole: 'coordinator' },
  { teamId: 'duo', entryRole: 'planner' },
  { teamId: 'solo', entryRole: 'solo' },
] as const;

/** Return-path instructions the entry point requires from the prompt engineer. */
const PROMPT_ENGINEER_RETURN_SENTENCES = [
  'Cite its version under Documents in the next work package.',
  'If you delegate to a builder, give the builder the exact wording and its acceptance checks.',
  '`<documentId>@<version>` — `design`',
] as const;

const RETURN_SECTION_HEADINGS = [
  '## Summary',
  '## Proposed text',
  '## Document ids',
  '### Pass the approved text to implementation',
] as const;

describe('cross-role script audit', () => {
  test('every preset team role prompt and handoff template honours the cross-role script', () => {
    expect(auditCrossRoleScript(collectedInput())).toEqual([]);
  });

  test('every built-in role prompt exposes the audit template commands', () => {
    for (const prompt of collectedInput().rolePrompts) {
      expect(prompt.text, `${prompt.teamId}: ${prompt.role}`).toContain(
        'View the coding standards audit template:'
      );
      expect(prompt.text, `${prompt.teamId}: ${prompt.role}`).toContain(
        'document view-template --kind coding-standards-audit'
      );
    }
  });

  test('only the reviewer prompt publishes a coding standards audit', () => {
    const prompts = collectedInput().rolePrompts;
    const publishers = new Set(
      prompts
        .filter((prompt) => prompt.text.includes('`coding-standards-audit` document'))
        .map((prompt) => prompt.role)
    );
    expect([...publishers]).toEqual(['reviewer']);

    const reviewer = prompts.find((prompt) => prompt.role === 'reviewer');
    expect(reviewer).toBeDefined();
    expect(reviewer?.text).toContain(
      'Publish one `coding-standards-audit` document per verification round'
    );
  });

  test('no handoff template carries a coding standards audit section', () => {
    const input = collectedInput();
    for (const pair of [
      ['architect', 'planner'],
      ['prompt-engineer', 'planner'],
      ['planner', 'builder'],
      ['specifier', 'builder'],
      ['builder', 'specifier'],
      ['specifier', 'coordinator'],
      ['coordinator', 'reviewer'],
    ] as const) {
      const teamId =
        pair[0] === 'specifier' || pair[0] === 'coordinator' || pair[1] === 'specifier'
          ? 'trio'
          : 'duo';
      const template = input.templates.find(
        (candidate) =>
          candidate.teamId === teamId &&
          candidate.fromRole === pair[0] &&
          candidate.toRole === pair[1]
      );
      expect(template, `${teamId}: ${pair[0]} → ${pair[1]}`).toBeDefined();
      expect(template?.text).not.toContain('## Coding standards audit');
    }
    expect(
      input.templates.every((template) => !template.text.includes('## Coding standards audit'))
    ).toBe(true);
    expect(input.templates.every((template) => !('mode' in template))).toBe(true);
    expect(input.templates.some((template) => /(?:^|\n)## Mode(?:\n|$)/.test(template.text))).toBe(
      false
    );
  });

  test('no preset prompt or template names the retired verifier role', () => {
    const input = collectedInput();
    for (const prompt of input.rolePrompts) {
      expect(prompt.text, `${prompt.teamId}: ${prompt.role}`).not.toContain('verifier');
    }
    for (const template of input.templates) {
      expect(
        template.text,
        `${template.teamId}: ${template.fromRole} → ${template.toRole}`
      ).not.toContain('verifier');
    }
  });

  test('no preset prompt or template names the retired game-asset-designer role', () => {
    const input = collectedInput();
    for (const prompt of input.rolePrompts) {
      expect(prompt.text, `${prompt.teamId}: ${prompt.role}`).not.toContain('game-asset-designer');
    }
    for (const template of input.templates) {
      expect(
        template.text,
        `${template.teamId}: ${template.fromRole} → ${template.toRole}`
      ).not.toContain('game-asset-designer');
    }
  });

  test('audits every preset team', () => {
    const input = collectedInput();
    expect([...new Set(input.rolePrompts.map((prompt) => prompt.teamId))].sort()).toEqual([
      'duo',
      'solo',
      'trio',
      'trio-v2',
    ]);
    expect([...new Set(input.templates.map((template) => template.teamId))].sort()).toEqual([
      'duo',
      'solo',
      'trio',
      'trio-v2',
    ]);
  });

  test('the trio-v2 refine return renders no template and yields no violation', () => {
    const input = collectedInput();
    expect(renderedTemplateText(input, 'trio-v2', 'refine', 'coordinator')).toBe('');
    expect(
      violationFor(input, 'trio-v2: refine → coordinator', 'missing-template')
    ).toBeUndefined();
  });

  test('a template block on the free-form pair yields one missing-template violation', () => {
    const input = withTemplate(
      collectedInput(),
      (template) =>
        template.teamId === 'trio-v2' &&
        template.fromRole === 'refine' &&
        template.toRole === 'coordinator',
      (template) => ({ ...template, text: '## Summary' })
    );

    expect(auditCrossRoleScript(input)).toEqual([
      expect.objectContaining({
        kind: 'missing-template',
        pair: 'trio-v2: refine → coordinator',
      }),
    ]);
  });

  test('an empty body on another pair still yields missing-template', () => {
    const input = withTemplate(
      collectedInput(),
      (template) =>
        template.teamId === 'trio-v2' &&
        template.fromRole === 'prime' &&
        template.toRole === 'refine',
      (template) => ({ ...template, text: '' })
    );

    expect(violationFor(input, 'trio-v2: prime → refine', 'missing-template')).toBeDefined();
  });

  test('declares a context expectation for every recipient role', () => {
    const input = collectedInput();
    const recipients = new Set(
      input.templates.map((template) => template.toRole).filter((role) => role !== 'user')
    );
    expect([...recipients].filter((role) => !(role in input.recipientExpectations))).toEqual([]);
  });

  test('no recipient expectation passes on a Summary section alone', () => {
    for (const [role, expectation] of Object.entries(RECIPIENT_CONTEXT_EXPECTATIONS)) {
      for (const [sender, tokens] of Object.entries(expectation.requiredBySender)) {
        expect(tokens.length, `${role} ← ${sender}`).toBeGreaterThan(1);
        expect(
          tokens.some((token) => token !== '## Summary'),
          `${role} ← ${sender}`
        ).toBe(true);
      }
    }
  });

  test('names the mismatched pair when a prompt advertises an undeclared target', () => {
    const input = collectedInput();
    const mutated: CrossRoleAuditInput = {
      ...input,
      rolePrompts: input.rolePrompts.map((prompt) =>
        prompt.teamId === 'trio' && prompt.role === 'builder'
          ? { ...prompt, advertisedTargets: [...prompt.advertisedTargets, 'researcher'] }
          : prompt
      ),
    };

    const violation = violationFor(mutated, 'trio: builder → researcher', 'undeclared-target');
    expect(violation).toBeDefined();
    expect(violation?.message).toContain('trio: builder → researcher');
  });

  test('names the pair when an advisory prompt advertises a target that is not runtime-available', () => {
    const input = collectedInput();
    const mutated: CrossRoleAuditInput = {
      ...input,
      rolePrompts: input.rolePrompts.map((prompt) =>
        prompt.teamId === 'solo' && prompt.role === 'solo'
          ? { ...prompt, advertisedTargets: ['solo', ...prompt.advertisedTargets] }
          : prompt
      ),
    };

    const violation = violationFor(mutated, 'solo: solo → solo', 'undeclared-target');
    expect(violation).toBeDefined();
    expect(violation?.message).toContain('solo: solo → solo');
  });

  test('names the pair when a prompt omits a runtime-available target', () => {
    const input = collectedInput();
    const mutated: CrossRoleAuditInput = {
      ...input,
      rolePrompts: input.rolePrompts.map((prompt) =>
        prompt.teamId === 'duo' && prompt.role === 'planner'
          ? {
              ...prompt,
              advertisedTargets: prompt.advertisedTargets.filter((target) => target !== 'user'),
            }
          : prompt
      ),
    };

    const violation = violationFor(mutated, 'duo: planner → user', 'unadvertised-target');
    expect(violation).toBeDefined();
    expect(violation?.message).toContain('duo: planner → user');
  });

  test('names the mismatched pair when the delegator omits context the recipient expects', () => {
    const input = collectedInput();
    const mutated = withTemplate(
      input,
      (template) =>
        template.teamId === 'trio' &&
        template.fromRole === 'specifier' &&
        template.toRole === 'builder',
      (template) => ({
        ...template,
        text: template.text.replaceAll('## Verification flags', '## Verification notes'),
      })
    );

    const violation = violationFor(mutated, 'trio: specifier → builder', 'missing-context');
    expect(violation).toBeDefined();
    expect(violation?.message).toContain('trio: specifier → builder');
  });

  test('names the mismatched pair when a template sends work to a third role', () => {
    const input = collectedInput();
    const mutated = withTemplate(
      input,
      (template) =>
        template.teamId === 'duo' &&
        template.fromRole === 'planner' &&
        template.toRole === 'architect',
      (template) => ({
        ...template,
        text: `${template.text}

chatroom handoff --chatroom-id="audit" --role="architect" --next-role="triage"
`,
      })
    );

    const violation = violationFor(mutated, 'duo: planner → architect', 'return-path');
    expect(violation).toBeDefined();
    expect(violation?.message).toContain('duo: planner → architect');
  });

  test.each([
    ['duo: planner → builder', 'duo', 'planner', 'builder'],
    ['trio: specifier → builder', 'trio', 'specifier', 'builder'],
  ] as const)(
    'names the mismatched pair when %s drops the grounding artifact',
    (pair, teamId, fromRole, toRole) => {
      const input = collectedInput();
      const mutated = withTemplate(
        input,
        (template) =>
          template.teamId === teamId &&
          template.fromRole === fromRole &&
          template.toRole === toRole,
        (template) => ({
          ...template,
          text: template.text.replaceAll(GROUNDING_REFERENCE_HEADING, '### Reference'),
        })
      );

      const violation = violationFor(mutated, pair, 'grounding-mismatch');
      expect(violation).toBeDefined();
      expect(violation?.message).toContain(pair);
    }
  );

  test('checks the grounding command, not a --role elsewhere in the template', () => {
    const input = collectedInput();
    const mutated = withTemplate(
      input,
      (template) =>
        template.teamId === 'duo' &&
        template.fromRole === 'planner' &&
        template.toRole === 'builder',
      (template) => {
        const headingIndex = template.text.indexOf(GROUNDING_REFERENCE_HEADING);
        expect(headingIndex).toBeGreaterThan(-1);
        const grounding = template.text.slice(headingIndex);
        return {
          ...template,
          text:
            template.text.slice(0, headingIndex) +
            grounding.replace('--role="builder"', '--role="architect"'),
        };
      }
    );

    const violation = violationFor(mutated, 'duo: planner → builder', 'grounding-mismatch');
    expect(violation).toBeDefined();
    expect(violation?.message).toContain('not addressed to the receiver "builder"');
  });

  test('every grounding-reference expectation has a rendered template', () => {
    const input = collectedInput();
    const rendered = new Set(
      input.templates.map(
        (template) => `${template.teamId}:${template.fromRole}→${template.toRole}`
      )
    );
    const missing = GROUNDING_REFERENCE_PAIRS.filter(
      (pair) => !rendered.has(`${pair.teamId}:${pair.fromRole}→${pair.toRole}`)
    );
    expect(missing).toEqual([]);
  });

  test('fails when a recipient guidance no longer states the context the table derives from it', () => {
    const input = collectedInput();
    const mutated: CrossRoleAuditInput = {
      ...input,
      rolePrompts: input.rolePrompts.map((prompt) =>
        prompt.teamId === 'trio' && prompt.role === 'reviewer'
          ? { ...prompt, text: prompt.text.replace('review target and focus', 'review scope') }
          : prompt
      ),
    };

    const violation = violationFor(
      mutated,
      'trio: coordinator → reviewer',
      'recipient-guidance-drift'
    );
    expect(violation).toBeDefined();
    expect(violation?.message).toContain('review target and focus');
  });

  test('fails every pair whose recipient has no declared context expectation', () => {
    const input = collectedInput();
    const recipientExpectations = { ...input.recipientExpectations };
    delete recipientExpectations['builder'];

    const violations = auditCrossRoleScript({ ...input, recipientExpectations });
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.every((violation) => violation.kind === 'missing-expectation')).toBe(true);
    expect(violations.every((violation) => violation.pair.endsWith('→ builder'))).toBe(true);
    expect(violations.every((violation) => violation.message.startsWith(violation.pair))).toBe(
      true
    );
  });

  test('renders prompt-engineer propagation edges in both directions', () => {
    const input = collectedInput();
    for (const { teamId, entryRole } of PROMPT_ENGINEER_ENTRY_ROUTES) {
      const incoming = renderedTemplateText(input, teamId, entryRole, 'prompt-engineer');
      expect(incoming, `${teamId}: ${entryRole} → prompt-engineer`).toContain(
        '### Writing standard context'
      );

      const returned = renderedTemplateText(input, teamId, 'prompt-engineer', entryRole);
      for (const sentence of PROMPT_ENGINEER_RETURN_SENTENCES) {
        expect(returned, `${teamId}: prompt-engineer → ${entryRole}`).toContain(sentence);
      }
    }
  });

  test('every entry point and the reviewer read history by conversation session', () => {
    const input = collectedInput();

    const renderedRolePrompt = (teamId: string, role: string): string => {
      const prompt = input.rolePrompts.find(
        (candidate) => candidate.teamId === teamId && candidate.role === role
      );
      expect(prompt, `${teamId}: ${role}`).toBeDefined();
      return prompt?.text ?? '';
    };

    const FORBIDDEN_PAGE_HISTORY = [
      'messages pages',
      '--page-id',
      'select the start page',
      'chatroom start',
    ] as const;

    for (const prompt of input.rolePrompts) {
      const label = `${prompt.teamId}: ${prompt.role}`;
      expect(prompt.text, label).toContain('**Conversation session:**');
      expect(prompt.text.match(/\*\*Conversation session:\*\*/g), label).toHaveLength(1);
      expect(prompt.text, label).toContain(
        'A conversation session is chatroom history; it is not the harness `session`.'
      );
      expect(prompt.text, label).toContain('messages sessions');
      expect(prompt.text, label).toMatch(/messages download .*--session-id="<session-id>"/);
      expect(prompt.text, label).not.toMatch(/messages download[^\n`]*--(before|after)/);
      for (const forbidden of FORBIDDEN_PAGE_HISTORY) {
        expect(prompt.text, label).not.toContain(forbidden);
      }
    }

    for (const { teamId, entryRole } of PROMPT_ENGINEER_ENTRY_ROUTES) {
      const label = `${teamId}: ${entryRole}`;
      const text = renderedRolePrompt(teamId, entryRole);
      expect(text, label).toContain('messages sessions');
      expect(text, label).toContain('messages download');
      expect(text, label).toContain("find the session that holds the user's request");
      expect(text, label).toContain('new-session="true"');
      expect(text.split('new-session="false"').length - 1, label).toBe(1);
      expect(text, label).not.toContain("The **latest page** is the user's current request");
      expect(text, label).not.toContain("If the user's last message was terse");
      for (const forbidden of FORBIDDEN_PAGE_HISTORY) {
        expect(text, label).not.toContain(forbidden);
      }

      const template = renderedTemplateText(input, teamId, entryRole, 'reviewer');
      expect(template, `${label} → reviewer`).toContain('## User message id');
      expect(template, `${label} → reviewer`).toContain("whether the user's request was achieved");
      expect(template, `${label} → reviewer`).not.toContain('messages pages');
    }

    for (const teamId of ['duo', 'solo', 'trio', 'trio-v2'] as const) {
      const label = `${teamId}: reviewer`;
      const text = renderedRolePrompt(teamId, 'reviewer');
      for (const anchor of [
        'messages sessions',
        'the session that contains the message',
        'Name the session id',
        'Do not mark a requirement',
        'outside the latest session',
        'no New Session marker exists',
        '## Objective',
        '## Scope and limits',
      ]) {
        expect(text, label).toContain(anchor);
      }
      expect(text, label).not.toContain('marker: none');
      expect(text, label).not.toContain('first page');
      for (const forbidden of FORBIDDEN_PAGE_HISTORY) {
        expect(text, label).not.toContain(forbidden);
      }
      expect(text, label).toContain("whether the user's request was achieved");
      expect(text, label).not.toContain("whether the user's last message was achieved");
      expect(text, label).not.toContain('For terse follow-ups');
    }

    for (const teamId of ['trio', 'trio-v2'] as const) {
      for (const prompt of input.rolePrompts.filter((candidate) => candidate.teamId === teamId)) {
        expect(prompt.text, `${teamId}: ${prompt.role}`).toContain('messages sessions');
        expect(prompt.text, `${teamId}: ${prompt.role}`).not.toContain('--page-id');
      }

      const historyPointerTemplates = input.templates.filter(
        (template) => template.teamId === teamId && template.text.includes('## History pointers')
      );
      expect(historyPointerTemplates.length, teamId).toBeGreaterThan(0);
      for (const template of historyPointerTemplates) {
        const label = `${teamId}: ${template.fromRole} → ${template.toRole}`;
        expect(template.text, label).toMatch(/session ids?/);
        expect(template.text, label).not.toContain('page ids');
        expect(template.text, label).not.toContain('--page-id');
      }
    }
  });

  test('carries the Trio and Duo builder brief sections and the Trio document citation', () => {
    const input = collectedInput();
    const edges: readonly {
      readonly pair: string;
      readonly teamId: string;
      readonly fromRole: string;
      readonly toRole: string;
      readonly tokens: readonly string[];
    }[] = [
      {
        pair: 'trio: coordinator → specifier',
        teamId: 'trio',
        fromRole: 'coordinator',
        toRole: 'specifier',
        tokens: ['## Documents', "Cite each specialist's document as `<id>@<version>`"],
      },
      {
        pair: 'trio: specifier → builder',
        teamId: 'trio',
        fromRole: 'specifier',
        toRole: 'builder',
        tokens: ['## Files to implement', '## Requirements (acceptance criteria)'],
      },
      {
        pair: 'duo: planner → builder',
        teamId: 'duo',
        fromRole: 'planner',
        toRole: 'builder',
        tokens: ['## Files to implement', '## Requirements (acceptance criteria)'],
      },
    ];
    for (const edge of edges) {
      const text = renderedTemplateText(input, edge.teamId, edge.fromRole, edge.toRole);
      for (const token of edge.tokens) {
        expect(text, edge.pair).toContain(token);
      }
    }
  });

  describe('prompt-engineer return instructions', () => {
    const cases = PROMPT_ENGINEER_ENTRY_ROUTES.flatMap((route) =>
      PROMPT_ENGINEER_RETURN_SENTENCES.map((sentence) => ({
        pair: `${route.teamId}: prompt-engineer → ${route.entryRole}`,
        teamId: route.teamId,
        toRole: route.entryRole,
        sentence,
      }))
    );

    test.each(cases)(
      '$pair names the edge when "$sentence" is removed',
      ({ pair, teamId, toRole, sentence }) => {
        const input = collectedInput();
        const before = renderedTemplateText(input, teamId, 'prompt-engineer', toRole);
        expect(before).toContain(sentence);

        const mutated = withTemplate(
          input,
          (template) =>
            template.teamId === teamId &&
            template.fromRole === 'prompt-engineer' &&
            template.toRole === toRole,
          (template) => ({ ...template, text: template.text.replace(sentence, '') })
        );

        const after = renderedTemplateText(mutated, teamId, 'prompt-engineer', toRole);
        expect(after).not.toContain(sentence);
        for (const heading of RETURN_SECTION_HEADINGS) {
          expect(after).toContain(heading);
        }

        const violation = violationFor(mutated, pair, 'missing-context');
        expect(violation).toBeDefined();
        expect(violation?.message).toContain(sentence);
        // The omitted token is the only failure; the rest of the fixture stays legitimate.
        expect(auditCrossRoleScript(mutated)).toEqual([violation]);
      }
    );
  });
});
