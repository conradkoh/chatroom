/**
 * sendLocalAction reveal-in-finder — Integration Tests
 *
 * Verifies the mutation enqueues `daemon.localAction` with `filePath`,
 * requires `filePath` for reveal-in-finder, and rejects unsafe paths.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import { t } from '../../test.setup';
import { createTestSession, registerMachineWithDaemon } from '../helpers/integration';
import { getInboxCommandsForMachine } from '../helpers/machine-command-inbox';

async function setup(suffix: string) {
  const { sessionId } = await createTestSession(`test-send-local-action-${suffix}`);
  const machineId = `machine-send-local-action-${suffix}`;
  await registerMachineWithDaemon(sessionId, machineId);
  return { sessionId, machineId };
}

describe('sendLocalAction reveal-in-finder', () => {
  test('enqueues daemon.localAction with action reveal-in-finder and filePath', async () => {
    const { sessionId, machineId } = await setup('1');

    await t.mutation(api.machines.sendLocalAction, {
      sessionId,
      machineId,
      action: 'reveal-in-finder',
      workingDir: '/tmp/test',
      filePath: 'src/foo.ts',
    });

    const rows = await getInboxCommandsForMachine(machineId, 'daemon.localAction');
    const row = rows.find((candidate) => candidate.command.type === 'daemon.localAction');
    expect(row?.command.type).toBe('daemon.localAction');
    if (row?.command.type === 'daemon.localAction') {
      expect(row.command.action).toBe('reveal-in-finder');
      expect(row.command.workingDir).toBe('/tmp/test');
      expect(row.command.filePath).toBe('src/foo.ts');
    }
  });

  test('rejects reveal-in-finder without filePath', async () => {
    const { sessionId, machineId } = await setup('2');

    await expect(
      t.mutation(api.machines.sendLocalAction, {
        sessionId,
        machineId,
        action: 'reveal-in-finder',
        workingDir: '/tmp/test',
      })
    ).rejects.toThrow('filePath is required for reveal-in-finder');
  });

  test('rejects filePath with path traversal', async () => {
    const { sessionId, machineId } = await setup('3');

    await expect(
      t.mutation(api.machines.sendLocalAction, {
        sessionId,
        machineId,
        action: 'reveal-in-finder',
        workingDir: '/tmp/test',
        filePath: '../secret',
      })
    ).rejects.toThrow('Invalid file path: path traversal not allowed');
  });

  test('rejects absolute filePath', async () => {
    const { sessionId, machineId } = await setup('4');

    await expect(
      t.mutation(api.machines.sendLocalAction, {
        sessionId,
        machineId,
        action: 'reveal-in-finder',
        workingDir: '/tmp/test',
        filePath: '/etc/passwd',
      })
    ).rejects.toThrow('Invalid file path: absolute paths not allowed');
  });

  test('accepts open-finder without filePath', async () => {
    const { sessionId, machineId } = await setup('5');

    await t.mutation(api.machines.sendLocalAction, {
      sessionId,
      machineId,
      action: 'open-finder',
      workingDir: '/tmp/test',
    });

    const rows = await getInboxCommandsForMachine(machineId, 'daemon.localAction');
    const row = rows.find((candidate) => candidate.command.type === 'daemon.localAction');
    expect(row?.command.type).toBe('daemon.localAction');
    if (row?.command.type === 'daemon.localAction') {
      expect(row.command.action).toBe('open-finder');
      expect(row.command.filePath).toBeUndefined();
    }
  });
});
