import { describe, expect, it, vi } from 'vitest';

import { buildMachineActions, type MachineAction } from './machineActions';

function handlers() {
  return {
    onRename: vi.fn(),
    onExport: vi.fn(),
    onImport: vi.fn(),
    onDelete: vi.fn(),
  };
}

function action(actions: MachineAction[], id: MachineAction['id']): MachineAction {
  const found = actions.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`missing action ${id}`);
  return found;
}

describe('buildMachineActions', () => {
  it('returns the four descriptors in menu order with delete as the only destructive one', () => {
    const actions = buildMachineActions(handlers());

    expect(actions.map((candidate) => candidate.id)).toEqual([
      'rename',
      'export',
      'import',
      'delete',
    ]);
    expect(actions.map((candidate) => candidate.label)).toEqual([
      'Rename',
      'Export chatrooms',
      'Import chatrooms…',
      'Delete machine…',
    ]);
    expect(
      actions.filter((candidate) => candidate.destructive).map((candidate) => candidate.id)
    ).toEqual(['delete']);
    expect(
      actions.every(
        (candidate) => candidate.disabled === undefined && candidate.disabledReason === undefined
      )
    ).toBe(true);
  });

  it('wires each descriptor to its own handler', () => {
    const wired = handlers();
    const actions = buildMachineActions(wired);

    for (const candidate of actions) candidate.onSelect();

    expect(wired.onRename).toHaveBeenCalledTimes(1);
    expect(wired.onExport).toHaveBeenCalledTimes(1);
    expect(wired.onImport).toHaveBeenCalledTimes(1);
    expect(wired.onDelete).toHaveBeenCalledTimes(1);
  });

  it('disables only the named actions and attaches one reason each', () => {
    const actions = buildMachineActions(handlers(), {
      disabled: {
        export: 'Needs a machine daemon to read chatrooms',
        delete: 'Delete it on the host: chatroom ephemeral machine delete',
      },
    });

    expect(action(actions, 'rename').disabled).toBeUndefined();
    expect(action(actions, 'import').disabled).toBeUndefined();
    expect(action(actions, 'export')).toMatchObject({
      disabled: true,
      disabledReason: 'Needs a machine daemon to read chatrooms',
    });
    expect(action(actions, 'delete')).toMatchObject({
      disabled: true,
      disabledReason: 'Delete it on the host: chatroom ephemeral machine delete',
    });
  });

  it('keeps a call without availability unchanged after a call with reasons', () => {
    buildMachineActions(handlers(), { disabled: { export: 'Needs a machine daemon' } });

    const plain = buildMachineActions(handlers());

    expect(plain.every((candidate) => candidate.disabled === undefined)).toBe(true);
    expect(plain.every((candidate) => candidate.disabledReason === undefined)).toBe(true);
  });
});
