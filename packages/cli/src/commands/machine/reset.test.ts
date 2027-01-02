/**
 * machine reset unit tests.
 *
 * The command is tested through `MachineResetDeps`; no test touches the real
 * `~/.chatroom/machine.json`.
 */

import { describe, expect, it, vi } from 'vitest';

import type { MachineResetDeps } from './reset.js';
import { machineReset } from './reset.js';
import type { MachineConfig } from '../../infrastructure/machine/types.js';
import type { TerminalPrompt } from '../../utils/terminal-prompt.js';

const CURRENT_URL = 'http://127.0.0.1:3210';
const OLD_ID = '4d4c9146-662f-482d-b5cf-3a326d7c4eb7';
const NEW_ID = '0f6f9d2f-7c5d-4e3a-9b1c-2d3e4f5a6b7c';

function currentConfig(): MachineConfig {
  return {
    machineId: OLD_ID,
    hostname: 'Mac.lan',
    os: 'darwin',
    registeredAt: '2026-04-28T04:17:44.156Z',
    lastSyncedAt: '2026-04-28T04:17:44.156Z',
    availableHarnesses: ['opencode-sdk'],
    harnessVersions: {},
  };
}

function createDeps(overrides: Partial<MachineResetDeps> = {}) {
  const out = vi.fn();
  const err = vi.fn();
  const exit = vi.fn();
  const rotateMachineIdentity = vi.fn().mockResolvedValue({
    previous: currentConfig(),
    next: { ...currentConfig(), machineId: NEW_ID },
  });
  const prompt: TerminalPrompt = {
    isInteractive: vi.fn().mockReturnValue(true),
    ask: vi.fn().mockResolvedValue('y'),
  };
  const deps: MachineResetDeps = {
    convexUrl: CURRENT_URL,
    loadMachineConfig: vi.fn().mockResolvedValue(currentConfig()),
    rotateMachineIdentity,
    isDaemonRunning: vi.fn().mockReturnValue({ running: false, pid: null }),
    prompt,
    out,
    err,
    exit,
    ...overrides,
  };
  return { deps, out, err, exit, rotateMachineIdentity, prompt };
}

function output(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls.map((call) => String(call[0])).join('\n');
}

describe('machineReset', () => {
  it('prints the old id, the consequence, and writes only after confirmation', async () => {
    const { deps, out, rotateMachineIdentity } = createDeps();

    await machineReset({}, deps);

    const text = output(out);
    expect(text).toContain(`ID: ${OLD_ID}`);
    expect(text).toContain(`Deployment: ${CURRENT_URL}`);
    expect(text).toContain('Mac.lan');
    expect(text).toContain(`The local state for machine identity ${OLD_ID} is no longer used.`);
    expect(text).toContain('~/.chatroom/machines/state/' + OLD_ID + '.json');
    expect(text).toContain('~/.chatroom/sync-state/' + OLD_ID + '/');
    expect(text).toContain('~/.chatroom/daemon/' + OLD_ID + '/');
    expect(text).toContain('Chatrooms bound to this machine identity must be rebound');
    expect(text).toContain(`✅ New machine identity: ${NEW_ID}`);
    expect(text).toContain(
      'Run "chatroom machine daemon start --owner-user-id <userId>" to register it.'
    );
    expect(rotateMachineIdentity).toHaveBeenCalledTimes(1);
  });

  it('accepts --yes without a prompt', async () => {
    const { deps, prompt, rotateMachineIdentity } = createDeps();

    await machineReset({ yes: true }, deps);

    expect(prompt.isInteractive).not.toHaveBeenCalled();
    expect(prompt.ask).not.toHaveBeenCalled();
    expect(rotateMachineIdentity).toHaveBeenCalledTimes(1);
  });

  it('leaves the identity unchanged when the user declines', async () => {
    const { deps, out, exit, rotateMachineIdentity, prompt } = createDeps();
    vi.mocked(prompt.ask).mockResolvedValue('n');

    await machineReset({}, deps);

    expect(rotateMachineIdentity).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
    expect(output(out)).toContain('⚪ Machine identity unchanged.');
  });

  it('refuses without --yes when stdin is not a terminal', async () => {
    const { deps, err, exit, rotateMachineIdentity, prompt } = createDeps();
    vi.mocked(prompt.isInteractive).mockReturnValue(false);

    await machineReset({}, deps);

    expect(rotateMachineIdentity).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
    expect(output(err)).toContain('❌ Machine reset requires confirmation.');
    expect(output(err)).toContain('Run "chatroom machine reset --yes" to confirm.');
    expect(prompt.ask).not.toHaveBeenCalled();
  });

  it('reports no identity and exits 0 without rotating', async () => {
    const { deps, out, exit, rotateMachineIdentity } = createDeps({
      loadMachineConfig: vi.fn().mockResolvedValue(null),
    });

    await machineReset({}, deps);

    expect(output(out)).toContain(`⚪ No machine identity for ${CURRENT_URL}.`);
    expect(output(out)).toContain(
      'Run "chatroom machine daemon start --owner-user-id <userId>" to create one.'
    );
    expect(rotateMachineIdentity).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  it('warns when the daemon is running', async () => {
    const { deps, out } = createDeps({
      isDaemonRunning: vi.fn().mockReturnValue({ running: true, pid: 1234 }),
    });

    await machineReset({ yes: true }, deps);

    expect(output(out)).toContain('⚠️  The daemon is running.');
    expect(output(out)).toContain('Restart it after the reset');
  });

  it('prints the write error and exits 1', async () => {
    const { deps, err, exit } = createDeps({
      rotateMachineIdentity: vi.fn().mockRejectedValue(new Error('disk full')),
    });

    await machineReset({ yes: true }, deps);

    expect(output(err)).toContain('❌ Could not reset the machine identity: disk full');
    expect(exit).toHaveBeenCalledWith(1);
  });
});
