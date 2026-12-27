import { describe, expect, it } from 'vitest';

import {
  deriveInitialMachineId,
  deriveInitialWorkingDir,
  isReadyToInitialize,
  resolveInitialSelection,
  shouldDeferInitUntilWorkspacesLoad,
  type InitializationInputs,
} from './initialization';
import type { AgentConfig, AgentHarness, MachineInfo } from '../../types/machine';
import type { Workspace } from '../../types/workspace';

function mkMachine(
  id: string,
  hostname: string,
  availableHarnesses: AgentHarness[] = ['cursor-sdk']
): MachineInfo {
  return {
    machineId: id,
    hostname,
    os: 'linux',
    availableHarnesses,
    harnessVersions: {},
  };
}

function mkRegisteredWorkspace(machineId: string, registeredAt: number): Workspace {
  return {
    machineId,
    workingDir: `/code/${machineId}`,
    id: `${machineId}::/code/${machineId}`,
    hostname: machineId,
    agentRoles: [],
    registeredAt,
    fileTreeSyncEnabled: true,
  };
}

function mkWorkspaceInDir(machineId: string, workingDir: string): Workspace {
  return {
    id: `${machineId}::${workingDir}`,
    machineId,
    hostname: 'host',
    workingDir,
    agentRoles: ['builder'],
    fileTreeSyncEnabled: true,
  };
}

function mkConfig(machineId: string, workingDir: string, updatedAt = 1): AgentConfig {
  return {
    machineId,
    hostname: 'host',
    role: 'builder',
    agentType: 'cursor-sdk',
    availableHarnesses: ['cursor-sdk'],
    workingDir,
    updatedAt,
  };
}

describe('deriveInitialMachineId', () => {
  const mA = mkMachine('a', 'host-a');
  const mB = mkMachine('b', 'host-b');
  const connected = [mA, mB];

  it('returns null when there are no connected machines', () => {
    expect(deriveInitialMachineId([], [], undefined)).toBeNull();
  });

  it('prefers running agent machine', () => {
    const running: AgentConfig = {
      ...mA,
      role: 'builder',
      agentType: 'cursor-sdk',
      workingDir: '/p',
      updatedAt: 1,
      spawnedAgentPid: 42,
    };
    expect(deriveInitialMachineId(connected, [running], running)).toBe('a');
  });

  it('returns a machine that already has role config on it', () => {
    const cfg: AgentConfig = {
      ...mA,
      role: 'builder',
      agentType: 'cursor-sdk',
      workingDir: '/p',
      updatedAt: 1,
    };
    expect(deriveInitialMachineId(connected, [cfg], undefined)).toBe('a');
  });

  it('returns null when nothing matches (no arbitrary first-machine fallback)', () => {
    expect(deriveInitialMachineId(connected, [], undefined)).toBeNull();
  });

  it('uses the most recently registered connected workspace when configs are absent', () => {
    expect(
      deriveInitialMachineId(connected, [], undefined, undefined, [
        mkRegisteredWorkspace('a', 100),
        mkRegisteredWorkspace('b', 200),
      ])
    ).toBe('b');
  });

  it('prefers role config machine over workspace machine', () => {
    const cfg: AgentConfig = {
      ...mA,
      role: 'builder',
      agentType: 'cursor-sdk',
      workingDir: '/p',
      updatedAt: 1,
    };
    expect(
      deriveInitialMachineId(connected, [cfg], undefined, undefined, [
        mkRegisteredWorkspace('b', 200),
      ])
    ).toBe('a');
  });

  it('prefers connected team config machine over workspace machine', () => {
    expect(
      deriveInitialMachineId(connected, [], undefined, 'a', [mkRegisteredWorkspace('b', 200)])
    ).toBe('a');
  });

  it('returns null when workspace machines are not connected', () => {
    expect(
      deriveInitialMachineId([mA], [], undefined, undefined, [mkRegisteredWorkspace('b', 200)])
    ).toBeNull();
  });
});

describe('deriveInitialWorkingDir', () => {
  describe('when machineId is set', () => {
    it('uses roleConfig.workingDir for the machine when present', () => {
      const result = deriveInitialWorkingDir(
        'm1',
        [mkConfig('m1', '/from-config')],
        [mkWorkspaceInDir('m1', '/from-workspace')]
      );
      expect(result).toBe('/from-config');
    });

    it('uses chatroomWorkspaces entry when config has no working dir', () => {
      const result = deriveInitialWorkingDir(
        'm1',
        [mkConfig('m1', '')],
        [mkWorkspaceInDir('m1', '/from-workspace')]
      );
      expect(result).toBe('/from-workspace');
    });
  });

  describe('fallbacks when machineId is not set', () => {
    it('uses latest roleConfig workingDir by updatedAt', () => {
      const result = deriveInitialWorkingDir(null, [
        mkConfig('m1', '/older', 1),
        mkConfig('m2', '/newer', 10),
      ]);
      expect(result).toBe('/newer');
    });

    it('returns empty string when no machine and no role configs', () => {
      const result = deriveInitialWorkingDir(null, []);
      expect(result).toBe('');
    });
  });
});

describe('shouldDeferInitUntilWorkspacesLoad', () => {
  it('defers when machine is selected and working dir may come from workspace registry', () => {
    expect(shouldDeferInitUntilWorkspacesLoad('m1', [])).toBe(true);
  });

  it('does not defer when role config already has working dir for the machine', () => {
    expect(shouldDeferInitUntilWorkspacesLoad('m1', [mkConfig('m1', '/from-config')])).toBe(false);
  });

  it('defers when no machine is known because workspace registry may restore it', () => {
    expect(shouldDeferInitUntilWorkspacesLoad(null, [mkConfig('m1', '/fallback')])).toBe(true);
  });

  it('defers when no machine and no role configs', () => {
    expect(shouldDeferInitUntilWorkspacesLoad(null, [])).toBe(true);
  });
});

describe('isReadyToInitialize', () => {
  const ready = {
    isInitialized: false,
    connectedCount: 1,
    workspaceId: undefined,
    configurationLoading: false,
  };

  it('is not ready once initialization has run', () => {
    expect(isReadyToInitialize({ ...ready, isInitialized: true })).toBe(false);
  });

  it('is not ready until a machine is connected', () => {
    expect(isReadyToInitialize({ ...ready, connectedCount: 0 })).toBe(false);
  });

  it('is ready when there is no selected workspace, whatever the config state', () => {
    expect(isReadyToInitialize({ ...ready, configurationLoading: true })).toBe(true);
  });

  it('waits for the selected workspace config to load', () => {
    expect(isReadyToInitialize({ ...ready, workspaceId: 'ws-1', configurationLoading: true })).toBe(
      false
    );
  });

  it('is ready once the selected workspace config has loaded', () => {
    expect(
      isReadyToInitialize({ ...ready, workspaceId: 'ws-1', configurationLoading: false })
    ).toBe(true);
  });

  it('waits for the machine harness list to load, so it never initializes against an empty list', () => {
    expect(isReadyToInitialize({ ...ready, harnessesLoading: true })).toBe(false);
  });

  it('is ready once the machine harness list has loaded', () => {
    expect(isReadyToInitialize({ ...ready, harnessesLoading: false })).toBe(true);
  });
});

describe('resolveInitialSelection', () => {
  const mA = mkMachine('a', 'host-a');
  const mB = mkMachine('b', 'host-b');
  const inputs = (overrides: Partial<InitializationInputs> = {}): InitializationInputs => ({
    connectedMachines: [mA, mB],
    roleConfigs: [],
    runningAgentConfig: undefined,
    ...overrides,
  });

  it('waits, returning null, while workspaces load and may still supply the machine', () => {
    expect(
      resolveInitialSelection(inputs({ connectedMachines: [mA], chatroomWorkspacesLoading: true }))
    ).toBeNull();
  });

  it('resolves an empty selection once workspaces have loaded and nothing matches', () => {
    expect(
      resolveInitialSelection(inputs({ connectedMachines: [mA], chatroomWorkspacesLoading: false }))
    ).toEqual({ machineId: null, harness: null, workingDir: '', seededFromConfig: false });
  });

  it('does not wait while loading when the role config already names the machine and its dir', () => {
    const result = resolveInitialSelection(
      inputs({
        connectedMachines: [mA],
        roleConfigs: [mkConfig('a', '/p')],
        chatroomWorkspacesLoading: true,
      })
    );
    expect(result).toMatchObject({ machineId: 'a', workingDir: '/p' });
  });

  it('uses the locked machine and working dir over the derived ones', () => {
    const result = resolveInitialSelection(
      inputs({
        roleConfigs: [mkConfig('a', '/p')],
        lockedMachineId: 'b',
        lockedWorkingDir: '/locked',
      })
    );
    expect(result).toMatchObject({ machineId: 'b', workingDir: '/locked' });
  });

  it('takes the harness from the saved config when the machine has it installed', () => {
    const result = resolveInitialSelection(inputs({ roleConfigs: [mkConfig('a', '/p')] }));
    expect(result).toEqual({
      machineId: 'a',
      harness: 'cursor-sdk',
      workingDir: '/p',
      seededFromConfig: true,
    });
  });

  it('takes the harness from the team config when the saved config is not installed', () => {
    const machine = mkMachine('a', 'host-a', ['cursor-sdk', 'opencode-sdk']);
    const result = resolveInitialSelection(
      inputs({
        connectedMachines: [machine],
        roleConfigs: [{ ...mkConfig('a', '/p'), agentType: 'claude-sdk' }],
        teamConfigHarness: 'opencode-sdk',
      })
    );
    expect(result).toMatchObject({
      machineId: 'a',
      harness: 'opencode-sdk',
      seededFromConfig: true,
    });
  });

  it('falls back to the only installed harness, without marking it as seeded', () => {
    const result = resolveInitialSelection(inputs({ lockedMachineId: 'a' }));
    expect(result).toMatchObject({
      machineId: 'a',
      harness: 'cursor-sdk',
      seededFromConfig: false,
    });
  });

  it('pre-selects claude-sdk for a fresh role when the machine reports three harnesses', () => {
    const machine = mkMachine('a', 'host-a', ['claude-sdk', 'opencode-sdk', 'pi-sdk']);
    const result = resolveInitialSelection(
      inputs({ connectedMachines: [machine], lockedMachineId: 'a' })
    );
    expect(result).toMatchObject({
      machineId: 'a',
      harness: 'claude-sdk',
      seededFromConfig: false,
    });
  });

  it('falls back to the first reported harness when claude-sdk is not installed', () => {
    const machine = mkMachine('a', 'host-a', ['opencode-sdk', 'pi-sdk']);
    const result = resolveInitialSelection(
      inputs({ connectedMachines: [machine], lockedMachineId: 'a' })
    );
    expect(result).toMatchObject({
      machineId: 'a',
      harness: 'opencode-sdk',
      seededFromConfig: false,
    });
  });

  it('selects claude-sdk when the machine reports deepseek-sdk and claude-sdk', () => {
    const machine = mkMachine('a', 'host-a', ['deepseek-sdk', 'claude-sdk']);
    const result = resolveInitialSelection(
      inputs({ connectedMachines: [machine], lockedMachineId: 'a' })
    );
    expect(result).toMatchObject({
      machineId: 'a',
      harness: 'claude-sdk',
      seededFromConfig: false,
    });
  });

  it('selects deepseek-sdk when the machine reports only deepseek-sdk', () => {
    const machine = mkMachine('a', 'host-a', ['deepseek-sdk']);
    const result = resolveInitialSelection(
      inputs({ connectedMachines: [machine], lockedMachineId: 'a' })
    );
    expect(result).toMatchObject({
      machineId: 'a',
      harness: 'deepseek-sdk',
      seededFromConfig: false,
    });
  });

  it('preselects a saved role config or team config with deepseek-sdk', () => {
    const machine = mkMachine('a', 'host-a', ['deepseek-sdk', 'cursor-sdk']);
    const saved = resolveInitialSelection(
      inputs({
        connectedMachines: [machine],
        roleConfigs: [{ ...mkConfig('a', '/p'), agentType: 'deepseek-sdk' }],
        lockedMachineId: 'a',
      })
    );
    expect(saved).toMatchObject({
      machineId: 'a',
      harness: 'deepseek-sdk',
      seededFromConfig: true,
    });

    const fromTeam = resolveInitialSelection(
      inputs({
        connectedMachines: [machine],
        teamConfigHarness: 'deepseek-sdk',
        lockedMachineId: 'a',
      })
    );
    expect(fromTeam).toMatchObject({
      machineId: 'a',
      harness: 'deepseek-sdk',
      seededFromConfig: true,
    });
  });

  it('leaves an opt-in role unconfigured when the surface must not start it', () => {
    const machine = mkMachine('a', 'host-a', ['claude-sdk', 'opencode-sdk']);
    const result = resolveInitialSelection(
      inputs({ connectedMachines: [machine], lockedMachineId: 'a', defaultHarnessAllowed: false })
    );
    expect(result).toMatchObject({ machineId: 'a', harness: null, seededFromConfig: false });
  });

  it('takes the working dir and the machine from the workspace registry when no config names them', () => {
    const result = resolveInitialSelection(
      inputs({
        connectedMachines: [mA],
        initializationWorkspaces: [mkRegisteredWorkspace('a', 100)],
      })
    );
    expect(result).toMatchObject({ machineId: 'a', workingDir: '/code/a' });
  });
});
