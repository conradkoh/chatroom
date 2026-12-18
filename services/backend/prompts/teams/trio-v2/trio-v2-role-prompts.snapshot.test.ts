/**
 * Characterisation snapshots for the trio-v2 team's role prompts.
 *
 * Pins the per-message role prompt and the init system prompt in CLI and
 * native variants for every role trio-v2 renders, plus focused routing checks.
 */

import { TEAM_PRESETS } from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import {
  renderInitSystemPrompt,
  renderRolePrompt,
  rolesUnderCharacterisation,
  type CharacterisationTeam,
} from '../role-prompt-characterisation';

const TEAM: CharacterisationTeam = {
  teamId: 'trio-v2',
  teamName: TEAM_PRESETS['trio-v2'].name,
  teamRoles: [...TEAM_PRESETS['trio-v2'].roles],
};

/** The four Project Stability Pyramid layers, in the order Refine must follow. */
const PYRAMID_LAYERS = [
  'folder and file structure',
  'type system',
  'runtime assertions',
  'unit tests',
] as const;

/**
 * Index of each marker inside `text`, in marker order.
 * Fails when a marker is absent: `indexOf` returns -1, which sorts to the front and
 * would let an order comparison pass with the marker missing.
 */
function markerIndexes(text: string, markers: readonly string[]): number[] {
  const indexes = markers.map((marker) => text.indexOf(marker));
  for (const index of indexes) expect(index).toBeGreaterThan(-1);
  return indexes;
}

describe('trio-v2 role prompts (characterisation)', () => {
  test.each(rolesUnderCharacterisation(TEAM))('%s role prompt', (role) => {
    expect(renderRolePrompt(TEAM, role)).toMatchSnapshot();
  });

  test.each(rolesUnderCharacterisation(TEAM))('%s init prompt (cli)', (role) => {
    expect(renderInitSystemPrompt(TEAM, role)).toMatchSnapshot();
  });

  test.each(rolesUnderCharacterisation(TEAM))('%s init prompt (native)', (role) => {
    expect(renderInitSystemPrompt(TEAM, role, 'claude-sdk')).toMatchSnapshot();
  });
});

describe('trio-v2 role routing', () => {
  const coordinator = renderRolePrompt(TEAM, 'coordinator');
  const prime = renderRolePrompt(TEAM, 'prime');
  const refine = renderRolePrompt(TEAM, 'refine');

  test('routes normal implementation to prime and rework to refine', () => {
    expect(coordinator).toContain('Send normal scoped implementation to `prime`.');
    expect(coordinator).toContain('Send existing-change rework to `refine`.');
    expect(coordinator).toContain('Only you can hand off to `user`');
    expect(coordinator).not.toContain('Only `specifier` ↔ `builder` hand off directly');
    expect(coordinator).not.toContain('Never hand off to `builder`');
    expect(coordinator).toContain(
      'Do not assign asset generation, or those asset-integration edits, to `uiux-engineer`'
    );
    expect(coordinator).toContain(
      'a change for the `prime` or `refine` that spans more than one file or surface'
    );
  });

  test('coordinator handles direct tasks and small edits within the boundary', () => {
    const workClassLine =
      '**Role class constraint:** Role class: work. Editing repository files is permitted for this role class. Your own role guidance may be stricter; where it is, follow it.';

    expect(coordinator).toContain('**Direct Tasks and Small Edits:**');
    expect(coordinator).toContain(
      'Apply this section instead of the routing rules and specialist gates for administrative tasks and small edits.'
    );
    expect(coordinator).toContain(
      '**Handle administrative tasks yourself.** Administrative tasks include repository housekeeping, mechanical prompt or documentation edits, configuration or metadata updates, and backlog or chatroom administration. Apply the small-edit boundary below to any repository edit these tasks need.'
    );
    expect(coordinator).toContain(
      '**Make small edits yourself without a `prime` handoff.** A small edit touches at most one file and 20 changed lines, and changes no application or agent behavior. Commit and push your small edits. Leave the working tree clean before you hand off to `user`.'
    );
    expect(coordinator).toContain(
      '**Send any change outside that boundary to `prime`.** Send any change that alters application behavior, a shared contract, schema, or public API to `prime`. Route prompt changes that alter agent behavior to `prompt-engineer` first.'
    );
    expect(coordinator).toContain(
      '**Send existing-change rework to `refine` even when it is a small edit.**'
    );
    expect(coordinator).toContain(
      "**Name each direct edit that affects a later work package in that package's `## Summary`.**"
    );
    expect(coordinator).toContain(workClassLine);
    expect(coordinator).not.toContain('Role class: coordination.');
    expect(coordinator).not.toContain('Editing repository files is forbidden for this role class.');

    const indexes = markerIndexes(coordinator, [
      '**Only you can hand off to `user`.**',
      '**Read each cited document before you act on it:**',
      '**Direct Tasks and Small Edits:**',
      '**Team composition:**',
    ]);
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
  });

  test('prime validates the idea and hands the change range to refine', () => {
    expect(prime).toContain('validate the proposed idea');
    expect(prime).toContain('Hand the change range');
    expect(prime).toContain('refine');
  });

  test('refine views the pyramid and follows its four layers in order', () => {
    expect(refine).toContain('chatroom document view-project-stability-pyramid');
    const layers = markerIndexes(refine, PYRAMID_LAYERS);
    expect(layers).toEqual([...layers].sort((a, b) => a - b));
    expect(refine).toContain('No handoff template exists for `refine` → `coordinator`');
  });

  test('no team-authored trio-v2 prompt names the Trio specifier role', () => {
    for (const prompt of [coordinator, prime, refine]) {
      expect(prompt).not.toContain('specifier');
    }
  });

  test('the layer-order guard rejects a prompt whose first layer is missing', () => {
    const withoutFirstLayer = refine.split('folder and file structure').join('');

    expect(() => markerIndexes(withoutFirstLayer, PYRAMID_LAYERS)).toThrow();
  });
});
