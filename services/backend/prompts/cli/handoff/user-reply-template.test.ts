import { TEAM_PRESETS } from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import {
  USER_REPLY_DECISIONS_HEADING,
  USER_REPLY_RISKS_HEADING,
  getUserReplyTemplate,
} from './user-reply-template';
import { SKILLS_REGISTRY } from '../../../src/domain/usecase/skills/registry';
import { WRITING_STANDARD } from '../../sections/writing-standard';
import { renderInitSystemPrompt } from '../../teams/role-prompt-characterisation';
import { listHandoffTemplatePairs, renderHandoffTemplate } from '../handoff-templates';

const replyPairs = [
  ['duo', 'planner'],
  ['solo', 'solo'],
  ['trio', 'coordinator'],
  ['trio-v2', 'coordinator'],
] as const;

const BULLET_RULE = 'Start each bullet with `[high]`, `[medium]`, or `[low]`.';
const OPTIONAL_SECTION_RULE = 'Omit a section and its heading when it has no entry.';
const NO_NONE_RULE = 'Do not write `None.`';
const LANGUAGE_RULE = 'Apply the `language` skill to the reply.';
const DECISIONS_GATE =
  'Write ## Decisions only when an open decision needs the user to choose now at high severity.';
const RISKS_GATE =
  'Write ## Risks only when the chatroom-task changed repository code, tests, configuration, or agent prompt text.';
const DECISIONS_ITEM_RULE = 'In the Decisions section, use only `[high]`.';
const SHARED_SOURCE_RULE = 'Read the delivery report you received for an open decision and a risk.';
const RISKS_EVIDENCE_RULE =
  'Treat a changed file, a commit hash, or a pull request as that evidence.';
const SECTION_CONDITION_RULE =
  "Write a section only when at least one entry meets that section's condition.";
const REPLY_TEMPLATE_POINTER =
  'Use the user reply template, which sets when `## Decisions` and `## Risks` render.';
const RETIRED_DECISIONS_FILL =
  'Fill ## Decisions with the choices and tradeoffs that change what the user receives.';
const RETIRED_RISKS_FILL = 'Fill ## Risks with the items that need the user to act or decide.';
const RETIRED_OWN_ITEMS = 'Use your own decisions and risks when no report records one.';
const RETIRED_TRIO_V2_OWN_ITEMS = 'Use your own decisions and risks when no message records one.';

function renderPair(teamId: string, fromRole: string, toRole: string): string {
  const pair = listHandoffTemplatePairs(teamId).find(
    (candidate) => candidate.fromRole === fromRole && candidate.toRole === toRole
  );
  if (!pair) throw new Error(`no template for ${teamId}:${fromRole}->${toRole}`);
  const output = renderHandoffTemplate(pair, { chatroomId: 'test-chatroom-id' });
  if (!output) throw new Error(`no rendered template for ${teamId}:${fromRole}->${toRole}`);
  return output;
}

const reviewerReply = () =>
  getUserReplyTemplate({ fromRole: 'reviewer', toRole: 'user', role: 'reviewer' });

describe('user reply template', () => {
  test('heading constants are the optional section headings', () => {
    expect(USER_REPLY_DECISIONS_HEADING).toBe('## Decisions');
    expect(USER_REPLY_RISKS_HEADING).toBe('## Risks');
  });

  test.each(replyPairs)(
    '%s %s reply carries both optional sections and the format rules',
    (teamId, fromRole) => {
      const reply = renderPair(teamId, fromRole, 'user');
      expect(reply).toContain(USER_REPLY_DECISIONS_HEADING);
      expect(reply).toContain(USER_REPLY_RISKS_HEADING);
      expect(reply).toContain(BULLET_RULE);
      expect(reply).toContain(OPTIONAL_SECTION_RULE);
      expect(reply).toContain(NO_NONE_RULE);
      expect(reply).toContain(LANGUAGE_RULE);
      expect(reply).not.toContain('**Decisions and risks**');
      expect(reply).not.toContain('write exactly `None.`');
      expect(reply).not.toContain('## Proof of Completion');
    }
  );

  test('the reviewer reply carries the same format contract', () => {
    const reply = reviewerReply();
    expect(reply).toContain(USER_REPLY_DECISIONS_HEADING);
    expect(reply).toContain(USER_REPLY_RISKS_HEADING);
    expect(reply).toContain(BULLET_RULE);
    expect(reply).toContain(OPTIONAL_SECTION_RULE);
    expect(reply).toContain(NO_NONE_RULE);
    expect(reply).toContain(LANGUAGE_RULE);
    expect(reply).not.toContain('**Decisions and risks**');
    expect(reply).not.toContain('write exactly `None.`');
  });

  test('the report producer lists the sections the entry point reads into the reply', () => {
    const builderReport = renderPair('duo', 'builder', 'planner');
    const reply = renderPair('duo', 'planner', 'user');
    for (const section of ['## Anomalies', '## Blockers / questions', '## Notes for review']) {
      expect(builderReport).toContain(section);
      expect(reply).toContain(section.replace('## ', ''));
    }
    expect(reply).not.toContain('read the builder delivery report');
  });

  test('the trio entry point reads the specifier report into the reply', () => {
    const specifierReport = renderPair('trio', 'specifier', 'coordinator');
    const reply = renderPair('trio', 'coordinator', 'user');
    for (const section of [
      '## Key Technical Decisions',
      '## Key Tradeoffs',
      '## Tech Debt Observed',
      '## Manual steps',
    ]) {
      expect(specifierReport).toContain(section);
      expect(reply).toContain(section.replace('## ', ''));
    }
  });

  test('every user reply states when each section renders', () => {
    const replies = [
      ...replyPairs.map(([teamId, fromRole]) => renderPair(teamId, fromRole, 'user')),
      reviewerReply(),
    ];
    for (const reply of replies) {
      expect(reply).toContain(DECISIONS_GATE);
      expect(reply).toContain(RISKS_GATE);
      expect(reply).toContain(RISKS_EVIDENCE_RULE);
      expect(reply).toContain(DECISIONS_ITEM_RULE);
      expect(reply).toContain(SECTION_CONDITION_RULE);
      expect(reply).toContain(OPTIONAL_SECTION_RULE);
      expect(reply).not.toContain('<only when a high open decision remains>');
      expect(reply).not.toContain('<only after an implementation pass>');
      expect(reply).not.toContain(RETIRED_DECISIONS_FILL);
      expect(reply).not.toContain(RETIRED_RISKS_FILL);
      expect(reply).not.toContain(RETIRED_OWN_ITEMS);
      expect(reply).not.toContain(RETIRED_TRIO_V2_OWN_ITEMS);
    }
    const trioV2Reply = renderPair('trio-v2', 'coordinator', 'user');
    expect(trioV2Reply).toContain(
      'Read the Prime handoff and the Refine return for an open decision.'
    );
    expect(trioV2Reply).toContain(
      'Read the Refine return for a changed file, a commit hash, or a pull request.'
    );
  });

  test('the shared reply names no report another role never receives', () => {
    for (const [teamId, fromRole] of [
      ['duo', 'planner'],
      ['solo', 'solo'],
      ['trio', 'coordinator'],
    ] as const) {
      const reply = renderPair(teamId, fromRole, 'user');
      expect(reply).toContain(SHARED_SOURCE_RULE);
      expect(reply).not.toContain('the specifier report');
      expect(reply).not.toContain('the builder report');
    }
    expect(reviewerReply()).toContain(SHARED_SOURCE_RULE);
  });

  test('the refine return supplies the evidence the trio-v2 Risks gate names', () => {
    const preset = TEAM_PRESETS['trio-v2'];
    const refinePrompt = renderInitSystemPrompt(
      { teamId: 'trio-v2', teamName: preset.name, teamRoles: [...preset.roles] },
      'refine'
    );
    const reply = renderPair('trio-v2', 'coordinator', 'user');
    expect(refinePrompt).toContain(
      'Name each changed file and the commit hash, or state that nothing changed.'
    );
    expect(reply).toContain(RISKS_EVIDENCE_RULE);
  });

  test('entry-point role guidance defers section conditions to the reply template', () => {
    const entryPointTeams = [
      ['duo', TEAM_PRESETS.duo],
      ['trio', TEAM_PRESETS.trio],
    ] as const;
    for (const [teamId, preset] of entryPointTeams) {
      const prompt = renderInitSystemPrompt(
        { teamId, teamName: preset.name, teamRoles: [...preset.roles] },
        preset.entryPoint
      );
      expect(prompt).toContain(REPLY_TEMPLATE_POINTER);
      expect(prompt).not.toContain('Fill `## Decisions` and `## Risks` from');
    }
  });
});

describe('language skill', () => {
  test('is registered with an activation-trigger description and the long-form rules', () => {
    const skill = SKILLS_REGISTRY.find((candidate) => candidate.skillId === 'language');
    expect(skill).toBeDefined();
    expect(skill?.description.startsWith('Use when')).toBe(true);
    const prompt = skill?.getPrompt({ cli: 'chatroom' }) ?? '';
    expect(prompt.startsWith('You have been activated with the "language" skill.')).toBe(true);
    expect(prompt).toContain(
      'Favor conciseness over grammatical correctness in user-facing handoffs.'
    );
  });

  test('the shared writing rule carries the conciseness sentence within the word budget', () => {
    expect(WRITING_STANDARD).toContain(
      'In user-facing handoffs, favor conciseness over grammatical correctness.'
    );
    expect(WRITING_STANDARD.trim().split(/\s+/).length).toBeLessThanOrEqual(160);
  });
});
