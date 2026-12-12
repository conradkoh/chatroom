import { describe, expect, test } from 'vitest';

import {
  USER_REPLY_DECISIONS_HEADING,
  USER_REPLY_RISKS_HEADING,
  getUserReplyTemplate,
} from './user-reply-template';
import { SKILLS_REGISTRY } from '../../../src/domain/usecase/skills/registry';
import { WRITING_STANDARD } from '../../sections/writing-standard';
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

function renderPair(teamId: string, fromRole: string, toRole: string): string {
  const pair = listHandoffTemplatePairs(teamId).find(
    (candidate) => candidate.fromRole === fromRole && candidate.toRole === toRole
  );
  if (!pair) throw new Error(`no template for ${teamId}:${fromRole}->${toRole}`);
  const output = renderHandoffTemplate(pair, { chatroomId: 'test-chatroom-id' });
  if (!output) throw new Error(`no rendered template for ${teamId}:${fromRole}->${toRole}`);
  return output;
}

const verifierReply = () =>
  getUserReplyTemplate({ fromRole: 'verifier', toRole: 'user', role: 'verifier' });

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

  test('the verifier reply carries the same format contract', () => {
    const reply = verifierReply();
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
