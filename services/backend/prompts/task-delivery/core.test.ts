import { describe, expect, test } from 'vitest';

import { appendTaskDeliveryHandoffSections, type TaskDeliveryParams } from './core';

const BASE_PARAMS: TaskDeliveryParams = {
  chatroomId: 'room-id',
  role: 'planner',
  cli: 'CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom',
  teamId: 'duo',
  task: { _id: 'task-id', content: 'Task body' },
  message: { _id: 'msg-id', senderRole: 'user' },
  availableHandoffTargets: ['builder', 'user'],
  isEntryPoint: true,
};

function renderHandoffSections(overrides: Partial<TaskDeliveryParams> = {}): string {
  const lines: string[] = [];
  appendTaskDeliveryHandoffSections(lines, { ...BASE_PARAMS, ...overrides });
  return lines.join('\n');
}

function expectNoEnhancerCeremony(output: string): void {
  expect(output).not.toContain('<handoff-enhancer>');
  expect(output).not.toContain('<enhancer-input>');
  expect(output).not.toContain('<handoff-enhancer-disabled>');
  expect(output).not.toContain('Immediately hand off the user request');
  expect(output).not.toContain('Planning Request (Planner → Enhancer)');
}

describe('appendTaskDeliveryHandoffSections — generic workflow', () => {
  test('entry-point user task recommends user and has no enhancer ceremony', () => {
    const output = renderHandoffSections();

    expect(output).toContain('1. Work on the task above.');
    expect(output).toContain('--next-role="user"');
    expect(output).toContain('When complete, you MUST run the handoff command');
    expectNoEnhancerCeremony(output);
  });

  test('entry-point task from a team member recommends user when available', () => {
    const output = renderHandoffSections({
      message: { _id: 'builder-msg', senderRole: 'builder' },
    });

    expect(output).toContain('--next-role="user"');
    expectNoEnhancerCeremony(output);
  });

  test('non-entry-point task returns to its sender', () => {
    const output = renderHandoffSections({
      role: 'builder',
      message: { _id: 'planner-msg', senderRole: 'planner' },
      availableHandoffTargets: ['planner', 'user'],
      isEntryPoint: false,
    });

    expect(output).toContain('--next-role="planner"');
    expectNoEnhancerCeremony(output);
  });

  test('configured architect and UI/UX targets are ordinary advertised capability data', () => {
    const output = renderHandoffSections({
      availableHandoffTargets: ['architect', 'uiux-engineer', 'builder', 'user'],
    });

    expect(output).toContain('<handoffs>');
    expect(output).toContain('**architect**');
    expect(output).toContain('--next-role="architect"');
    expect(output).toContain('**uiux-engineer**');
    expectNoEnhancerCeremony(output);
  });

  test('a task from the configured ephemeral role follows standard intake recommendations', () => {
    const output = renderHandoffSections({
      message: { _id: 'ephemeral-msg', senderRole: 'enhancer' },
      availableHandoffTargets: ['builder', 'user'],
    });

    expect(output).toContain('--next-role="user"');
    expect(output).not.toContain('origin-user-message-id');
    expectNoEnhancerCeremony(output);
  });

  test('stale enhancer targets are omitted from capabilities and primary recommendations', () => {
    const output = renderHandoffSections({
      message: { _id: 'stale-msg', senderRole: 'enhancer' },
      availableHandoffTargets: ['enhancer', 'architect', 'user'],
      isEntryPoint: false,
    });

    expect(output).not.toContain('**enhancer**');
    expect(output).not.toContain('--next-role="enhancer"');
    expect(output).toContain('--next-role="architect"');
    expectNoEnhancerCeremony(output);
  });
});

describe('appendTaskDeliveryHandoffSections — pair templates', () => {
  test('renders the concise user reply without mode instructions', () => {
    const output = renderHandoffSections({});
    expect(output).toContain('### Handoff template `planner` → `user`');
    expect(output).toContain('concise response the user should see');
    expect(output).not.toMatch(/chatroom handoff (?:view-template|list-templates)[^\n]*--mode/);
    expect(output).not.toContain('<chat-mode>');
  });
});

describe('appendTaskDeliveryHandoffSections — reviewer gate', () => {
  const REVIEWER_TARGETS = ['architect', 'reviewer', 'builder', 'user'];

  function renderWithReviewerTarget(overrides: Partial<TaskDeliveryParams> = {}): string {
    return renderHandoffSections({
      role: 'planner',
      isEntryPoint: true,
      availableHandoffTargets: REVIEWER_TARGETS,
      ...overrides,
    });
  }

  test.each(['user' as const, 'builder' as const])(
    'entry-point planner task from %s includes the reviewer gate',
    (senderRole) => {
      const output = renderWithReviewerTarget({
        message: { _id: 'msg-id', senderRole },
      });

      expect(output).toContain('<reviewer-gate>');
      expect(output).toContain('Maximum 2 verification rounds per user message');
    }
  );

  test('entry-point planner task includes the reviewer gate', () => {
    const output = renderWithReviewerTarget({
      message: { _id: 'user-msg', senderRole: 'user' },
    });

    expect(output).toContain('<reviewer-gate>');
    expect(output).toContain('## Reviewer Verification Gate');
  });

  test('builder role omits the reviewer gate', () => {
    const output = renderWithReviewerTarget({
      role: 'builder',
      isEntryPoint: false,
      message: { _id: 'planner-msg', senderRole: 'planner' },
    });

    expect(output).not.toContain('<reviewer-gate>');
  });

  test('non-entry-point planner omits the reviewer gate', () => {
    const output = renderWithReviewerTarget({
      isEntryPoint: false,
      message: { _id: 'builder-msg', senderRole: 'builder' },
    });

    expect(output).not.toContain('<reviewer-gate>');
  });

  test('a target list without reviewer omits the reviewer gate', () => {
    const output = renderWithReviewerTarget({
      availableHandoffTargets: ['architect', 'builder', 'user'],
      message: { _id: 'user-msg', senderRole: 'user' },
    });

    expect(output).not.toContain('<reviewer-gate>');
  });
});

describe('appendTaskDeliveryHandoffSections — solo reviewer gate', () => {
  // Solo has no builder, so the gate must direct the entry point to rework itself.
  const SOLO_REVIEWER_TARGETS = ['architect', 'reviewer', 'uiux-engineer', 'user'];

  function renderSolo(overrides: Partial<TaskDeliveryParams> = {}): string {
    return renderHandoffSections({
      role: 'solo',
      isEntryPoint: true,
      availableHandoffTargets: SOLO_REVIEWER_TARGETS,
      ...overrides,
    });
  }

  test('solo entry point includes the gate with self-rework', () => {
    const output = renderSolo({
      message: { _id: 'user-msg', senderRole: 'user' },
    });

    expect(output).toContain('<reviewer-gate>');
    expect(output).toContain('do it yourself, then request round 2');
    expect(output).not.toContain('delegate to `builder`');
  });

  test('solo entry point includes the gate for user tasks', () => {
    const output = renderSolo({
      message: { _id: 'user-msg', senderRole: 'user' },
    });

    expect(output).toContain('<reviewer-gate>');
    expect(output).toContain('## Reviewer Verification Gate');
  });
});

describe('appendTaskDeliveryHandoffSections — triage handoff templates', () => {
  // Triage's report template must be inlined in task delivery for both team shapes.
  test.each([
    ['duo', 'planner'],
    ['solo', 'solo'],
  ])('%s triage delivery inlines the triage → %s report template', (teamId, entryPoint) => {
    const output = renderHandoffSections({
      teamId,
      role: 'triage',
      isEntryPoint: false,
      message: { _id: 'entry-msg', senderRole: entryPoint },
      availableHandoffTargets: [entryPoint, 'user'],
    });

    expect(output).toContain('Use these structures when handing off.');
    expect(output).toContain(`### Handoff template \`triage\` → \`${entryPoint}\``);
    expect(output).toContain(`Handoff template \`triage\` → \`${entryPoint}\``);
    expect(output).toContain('## Root cause');
  });

  test('duo planner entry-point delivery inlines the planner → triage template', () => {
    const output = renderHandoffSections({
      teamId: 'duo',
      role: 'planner',
      isEntryPoint: true,
      message: { _id: 'user-msg', senderRole: 'user' },
      availableHandoffTargets: ['triage', 'builder', 'user'],
    });

    expect(output).toContain('### Handoff template `planner` → `triage`');
    expect(output).toContain('Handoff template `planner` → `triage`');
  });

  test('duo triage delivery includes the handoff templates block', () => {
    const output = renderHandoffSections({
      teamId: 'duo',
      role: 'triage',
      isEntryPoint: false,
      message: { _id: 'planner-msg', senderRole: 'planner' },
      availableHandoffTargets: ['planner', 'user'],
    });

    expect(output).toContain('<handoff-templates>');
    expect(output).toContain('### Handoff template `triage` → `planner`');
    expect(output).toContain('Handoff template `triage` → `planner`');
  });
});

describe('appendTaskDeliveryHandoffSections — pair-addressed next-steps and handoffs', () => {
  test('next-steps names the primary pair for a duo planner user task', () => {
    const output = renderHandoffSections();

    expect(output).toContain(
      'Fill in the message using the `planner` → `user` template (the "### Handoff template `planner` → `user`" block in `<handoff-templates>` below); do not use a template addressed to a different recipient.'
    );
  });

  test('next-steps names the return pair for a builder task from the planner', () => {
    const output = renderHandoffSections({
      role: 'builder',
      message: { _id: 'planner-msg', senderRole: 'planner' },
      availableHandoffTargets: ['planner', 'user'],
      isEntryPoint: false,
    });

    expect(output).toContain('Fill in the message using the `builder` → `planner` template');
  });

  test('next-steps names the planner → builder pair when builder is the primary target', () => {
    const output = renderHandoffSections({
      teamId: 'duo',
      role: 'planner',
      message: { _id: 'planner-msg', senderRole: 'planner' },
      availableHandoffTargets: ['builder', 'user'],
      isEntryPoint: false,
    });

    expect(output).toContain('Fill in the message using the `planner` → `builder` template');
  });

  test('handoffs annotate pairs with their template and non-pairs as free-form', () => {
    const output = renderHandoffSections({
      teamId: 'duo',
      role: 'planner',
      isEntryPoint: true,
      message: { _id: 'user-msg', senderRole: 'user' },
      availableHandoffTargets: ['builder', 'architect', 'user'],
    });

    expect(output).toContain('**builder** — template: `planner` → `builder`');
    expect(output).toContain('**architect** — template: `planner` → `architect`');
    expect(output).toContain('**user** — template: `planner` → `user`');
  });

  test('handoffs mark targets without a pair as free-form', () => {
    const output = renderHandoffSections({
      teamId: 'duo',
      role: 'builder',
      isEntryPoint: false,
      message: { _id: 'planner-msg', senderRole: 'planner' },
      availableHandoffTargets: ['planner', 'reviewer'],
    });

    expect(output).toContain('**planner** — template: `builder` → `planner`');
    expect(output).toContain('**reviewer** — no template (free-form)');
  });

  test('custom team emits no <handoff-templates> block and uses the free-form sentence', () => {
    const output = renderHandoffSections({
      teamId: 'tri',
      role: 'planner',
      isEntryPoint: true,
      message: { _id: 'user-msg', senderRole: 'user' },
      availableHandoffTargets: ['builder', 'user'],
    });

    expect(output).not.toContain('<handoff-templates>');
    expect(output).toContain(
      'No handoff template is defined for `planner` → `user`; write a complete free-form message.'
    );
    expect(output).toContain('**builder** — no template (free-form)');
  });
});

describe('appendTaskDeliveryHandoffSections — trio v2 roles', () => {
  test('a refine task from prime uses the free-form return and no template heading', () => {
    const output = renderHandoffSections({
      teamId: 'trio-v2',
      role: 'refine',
      message: { _id: 'm', senderRole: 'prime' },
      availableHandoffTargets: ['coordinator'],
      isEntryPoint: false,
    });

    expect(output).toContain('No handoff template is defined for `refine` → `coordinator`');
    expect(output).toContain('**coordinator** — no template (free-form)');
    expect(output).not.toContain('### Handoff template `refine` → `coordinator`');
  });

  test('a prime task from the coordinator recommends the refine handoff', () => {
    const output = renderHandoffSections({
      teamId: 'trio-v2',
      role: 'prime',
      message: { _id: 'm', senderRole: 'coordinator' },
      availableHandoffTargets: ['refine', 'coordinator'],
      isEntryPoint: false,
    });

    expect(output).toContain('--next-role="refine"');
    expect(output).toContain('### Handoff template `prime` → `refine`');
  });

  test('the reviewer gate names refine in trio v2 and builder in trio', () => {
    const trioV2 = renderHandoffSections({
      teamId: 'trio-v2',
      role: 'coordinator',
      isEntryPoint: true,
      message: { _id: 'user-msg', senderRole: 'user' },
      availableHandoffTargets: ['coordinator', 'refine', 'reviewer', 'user'],
    });
    expect(trioV2).toContain('<reviewer-gate>');
    expect(trioV2).toContain('delegate to `refine`');

    const trio = renderHandoffSections({
      teamId: 'trio',
      role: 'coordinator',
      isEntryPoint: true,
      message: { _id: 'user-msg', senderRole: 'user' },
      availableHandoffTargets: ['builder', 'reviewer', 'user'],
    });
    expect(trio).toContain('<reviewer-gate>');
    expect(trio).toContain('delegate to `builder`');
  });
});
