import { TEAM_PRESET_IDS } from '@workspace/shared/domain/team-kind';
import { TEAM_PRESETS } from '@workspace/shared/domain/team-presets';
import { describe, expect, test, vi } from 'vitest';

import { getTeam, listTeamPresets, setTeam } from './index.js';

function deps() {
  return {
    backend: {
      query: vi.fn(),
      mutation: vi
        .fn()
        .mockResolvedValue({ outcome: 'switched', activeAgentCount: 0, commandIds: [] }),
    },
    session: { getSessionId: vi.fn().mockResolvedValue('session_1') },
  };
}

describe('team commands', () => {
  test('lists supported presets', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await listTeamPresets();
    expect(log.mock.calls.join('\n')).toContain(
      'duo — Duo (planner, product-manager, architect, prompt-engineer, researcher, triage, reviewer, uiux-engineer, game-asset-designer, verifier, builder) entry: planner'
    );
    expect(log.mock.calls.join('\n')).toContain(
      'solo — Solo (solo, product-manager, architect, prompt-engineer, triage, uiux-engineer, verifier) entry: solo'
    );
    expect(log.mock.calls.join('\n')).toContain(
      'trio — Trio (coordinator, product-manager, architect, prompt-engineer, researcher, triage, reviewer, uiux-engineer, game-asset-designer, verifier, specifier, builder) entry: coordinator'
    );
    expect(log.mock.calls.join('\n')).toContain(
      'trio-v2 — Trio v2 (coordinator, product-manager, architect, prompt-engineer, researcher, triage, reviewer, uiux-engineer, game-asset-designer, verifier, prime, refine) entry: coordinator'
    );
    log.mockRestore();
  });

  test('prints the default preset first', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await listTeamPresets();
    const lines = log.mock.calls.map(([line]) => String(line));
    const printedIds = lines.slice(1).map((line) => line.split(' — ')[0]?.trim());
    expect(printedIds).toEqual(['trio-v2', 'duo', 'solo', 'trio']);
    log.mockRestore();
  });

  test('lists every canonical role and entry point for each preset', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await listTeamPresets();
    const output = log.mock.calls.join('\n');
    for (const teamId of TEAM_PRESET_IDS) {
      const preset = TEAM_PRESETS[teamId];
      expect(output).toContain(
        `${teamId} — ${preset.name} (${preset.roles.join(', ')}) entry: ${preset.entryPoint}`
      );
    }
    log.mockRestore();
  });

  test('gets the current team from the backend', async () => {
    const d = deps();
    d.backend.query.mockResolvedValue({
      teamId: 'solo',
      teamName: 'Solo',
      teamRoles: ['solo'],
      teamEntryPoint: 'solo',
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await getTeam('room_1', d);
    expect(d.backend.query).toHaveBeenCalled();
    expect(log.mock.calls.join('\n')).toContain('Current team: solo (Solo)');
    log.mockRestore();
  });

  test('sets a valid team preset', async () => {
    const d = deps();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await setTeam('room_1', 'solo', d);
    expect(d.backend.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        sessionId: 'session_1',
        chatroomId: 'room_1',
        teamStructureId: 'solo',
        confirmation: 'explicit',
      })
    );
    log.mockRestore();
  });

  test('sets the trio preset', async () => {
    const d = deps();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await setTeam('room_1', 'trio', d);
    expect(d.backend.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        sessionId: 'session_1',
        chatroomId: 'room_1',
        teamStructureId: 'trio',
        confirmation: 'explicit',
      })
    );
    log.mockRestore();
  });

  test('sets the trio-v2 preset', async () => {
    const d = deps();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await setTeam('room_1', 'trio-v2', d);
    expect(d.backend.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        sessionId: 'session_1',
        chatroomId: 'room_1',
        teamStructureId: 'trio-v2',
        confirmation: 'explicit',
      })
    );
    log.mockRestore();
  });

  test('reports a requested stop without claiming a physical stop', async () => {
    const d = deps();
    d.backend.mutation.mockResolvedValue({
      outcome: 'switched',
      activeAgentCount: 2,
      commandIds: ['cmd-1'],
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await setTeam('room_1', 'solo', d);
    const output = log.mock.calls.join('\n');
    expect(output).toContain('Stop requested');
    expect(output).not.toContain('Agents stopped');
    log.mockRestore();
  });

  test('reports an unchanged team without a stop', async () => {
    const d = deps();
    d.backend.mutation.mockResolvedValue({
      outcome: 'unchanged',
      activeAgentCount: 0,
      commandIds: [],
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await setTeam('room_1', 'solo', d);
    const output = log.mock.calls.join('\n');
    expect(output).toContain('already set');
    expect(output).not.toContain('Stop requested');
    log.mockRestore();
  });

  test('rejects unknown team preset before backend access', async () => {
    const d = deps();
    await expect(setTeam('room_1', 'unknown', d)).rejects.toThrow('Unknown team preset');
    expect(d.backend.mutation).not.toHaveBeenCalled();
  });
});
