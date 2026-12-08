/**
 * Tests for the pair-keyed handoff template listing (discovery command data).
 */

import { describe, expect, test } from 'vitest';

import { listHandoffTemplatesCommand } from './list-templates';
import { HandoffTemplatePairError } from './pair';
import { getPlannerBuilderCodeTemplate } from '../../teams/duo/handoff-templates/planner-builder-code';

const plannerBuilderBody = getPlannerBuilderCodeTemplate({
  fromRole: 'planner',
  toRole: 'builder',
});

function expectPairError(fn: () => unknown): HandoffTemplatePairError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HandoffTemplatePairError);
    return error as HandoffTemplatePairError;
  }
  throw new Error('expected HandoffTemplatePairError');
}

describe('listHandoffTemplatesCommand', () => {
  test('prints the pair descriptor, send command, reply pair, and template body', () => {
    const output = listHandoffTemplatesCommand({
      from: 'planner',
      to: 'builder',
      mode: 'code',
      teamId: 'duo',
    });

    expect(output).toContain(
      'Handoff template `planner` → `builder` (team: `duo`, key: `duo:planner->builder`)'
    );
    expect(output).toContain(
      'Send with: chatroom handoff --chatroom-id="<chatroom-id>" --role="planner" --next-role="builder"'
    );
    expect(output).toContain(
      'Reply pair: `builder` → `planner` (view: chatroom handoff view-template --from="builder" --to="planner" --team-id="duo")'
    );
    expect(output).toContain(plannerBuilderBody);
  });

  test('prints the reply pair for a role recipient', () => {
    const output = listHandoffTemplatesCommand({
      from: 'builder',
      to: 'planner',
      mode: 'code',
      teamId: 'duo',
    });

    expect(output).toContain('Reply pair: `planner` → `builder`');
  });

  test('prints no reply pair for the terminal user recipient', () => {
    const output = listHandoffTemplatesCommand({
      from: 'planner',
      to: 'user',
      mode: 'chat',
      teamId: 'duo',
    });

    expect(output).toContain('Reply pair: none (`user` replies free-form)');
  });

  test('prefixes the commands with the CLI env prefix', () => {
    const output = listHandoffTemplatesCommand({
      from: 'planner',
      to: 'builder',
      mode: 'code',
      teamId: 'duo',
      cli: 'CHATROOM_CONVEX_URL=x chatroom',
    });

    expect(output).toContain(
      'Send with: CHATROOM_CONVEX_URL=x chatroom handoff --chatroom-id="<chatroom-id>"'
    );
    expect(output).toContain(
      'view: CHATROOM_CONVEX_URL=x chatroom handoff view-template --from="builder" --to="planner"'
    );
  });

  test('legacy mode values do not change the planner → user reply', () => {
    const chat = listHandoffTemplatesCommand({
      from: 'planner',
      to: 'user',
      mode: 'chat',
      teamId: 'duo',
    });
    const code = listHandoffTemplatesCommand({
      from: 'planner',
      to: 'user',
      mode: 'code',
      teamId: 'duo',
    });

    expect(chat).toContain('key: `duo:planner->user`');
    expect(chat).toBe(code);
    expect(chat).not.toContain('Proof of Completion');
  });

  test('a mode-agnostic pair renders the same body for chat and code', () => {
    const chat = listHandoffTemplatesCommand({
      from: 'planner',
      to: 'builder',
      mode: 'chat',
      teamId: 'duo',
    });
    const code = listHandoffTemplatesCommand({
      from: 'planner',
      to: 'builder',
      mode: 'code',
      teamId: 'duo',
    });

    expect(chat).toContain(plannerBuilderBody);
    expect(code).toContain(plannerBuilderBody);
    // The header block (mode label, key, reply command) differs; the body is identical.
    const bodyAfterHeader = (output: string): string => output.slice(output.indexOf('\n\n') + 2);
    expect(bodyAfterHeader(chat)).toBe(bodyAfterHeader(code));
  });

  test('legacy role-only input lists every pair from that role', () => {
    const error = expectPairError(() =>
      listHandoffTemplatesCommand({ legacyRole: 'planner', teamId: 'duo' })
    );

    expect(error.code).toBe('LEGACY_ROLE_FLAGS');
    expect(error.message).toContain('handoff list-templates no longer accepts --role/--next-role.');
    for (const to of [
      'user',
      'builder',
      'architect',
      'prompt-engineer',
      'product-manager',
      'uiux-engineer',
      'triage',
      'researcher',
      'reviewer',
      'game-asset-designer',
      'verifier',
    ]) {
      expect(error.message).toContain(
        `chatroom handoff list-templates --from="planner" --to="${to}" --team-id="duo"`
      );
    }
    expect(error.message.match(/chatroom handoff list-templates --from="planner"/g)).toHaveLength(
      11
    );
  });

  test('missing --to fails with the exact MISSING_PAIR text', () => {
    const error = expectPairError(() =>
      listHandoffTemplatesCommand({ from: 'planner', teamId: 'duo' })
    );

    expect(error.code).toBe('MISSING_PAIR');
    expect(error.message).toBe(
      [
        'handoff list-templates requires both --from and --to (missing: --to). Handoff templates are keyed by the (sender, recipient) pair.',
        'Example: chatroom handoff list-templates --from="planner" --to="builder" --team-id="duo"',
      ].join('\n')
    );
  });

  test('an omitted or unknown legacy mode does not affect the selected pair', () => {
    const withoutMode = listHandoffTemplatesCommand({ from: 'planner', to: 'user', teamId: 'duo' });
    const unknownMode = listHandoffTemplatesCommand({
      from: 'planner',
      to: 'user',
      mode: 'bogus',
      teamId: 'duo',
    });
    expect(withoutMode).toBe(unknownMode);
    expect(withoutMode).not.toContain('--mode');
  });

  test('unknown team fails with the exact UNKNOWN_TEAM text', () => {
    const error = expectPairError(() =>
      listHandoffTemplatesCommand({ from: 'planner', to: 'builder', teamId: 'tri' })
    );

    expect(error.code).toBe('UNKNOWN_TEAM');
    expect(error.message).toBe('Unknown team "tri". Known teams: duo, solo, trio, trio-v2.');
  });

  test('prints the free-form notice and keeps the send command for the trio-v2 refine return', () => {
    expect(
      listHandoffTemplatesCommand({ from: 'refine', to: 'coordinator', teamId: 'trio-v2' })
    ).toBe(
      [
        'Handoff template `refine` → `coordinator` (team: `trio-v2`, key: `trio-v2:refine->coordinator`)',
        'Send with: chatroom handoff --chatroom-id="<chatroom-id>" --role="refine" --next-role="coordinator" << \'CHATROOM_HANDOFF_END\'',
        'Reply pair: `coordinator` → `refine` (view: chatroom handoff view-template --from="coordinator" --to="refine" --team-id="trio-v2")',
        '',
        'No handoff template for "refine" → "coordinator" in team "trio-v2".',
      ].join('\n')
    );
  });
});
