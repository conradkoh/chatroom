import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCommandPaletteCommands } from './useCommandPaletteCommands';

import { fuzzyFilter } from '@/lib/fuzzyMatch';

vi.mock('../../features/run-command/hooks/useCommandFavorites', () => ({
  useCommandFavorites: () => ({
    favorites: new Set(['dev']),
    toggle: vi.fn(),
    isFavorite: vi.fn(),
    revision: 0,
  }),
}));

const { clearUsage } = vi.hoisted(() => ({
  clearUsage: vi.fn(),
}));

vi.mock('../../features/run-command/hooks/useCommandUsage', () => ({
  useCommandUsage: () => ({
    clearUsage,
    revision: 0,
  }),
}));

const { mockEligibilityState, eligibilityQueryArgs } = vi.hoisted(() => ({
  mockEligibilityState: { value: undefined as unknown },
  eligibilityQueryArgs: [] as unknown[],
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (_ref: unknown, args: unknown) => {
    if (args === 'skip') return undefined;
    eligibilityQueryArgs.push(args);
    return mockEligibilityState.value;
  },
}));

describe('useCommandPaletteCommands', () => {
  const baseProps = {
    onOpenSettings: vi.fn(),
    onOpenGitPanel: vi.fn(),
    onOpenBacklog: vi.fn(),
    onOpenPendingReview: vi.fn(),
    onOpenChatroomSwitcher: vi.fn(),
    onOpenFileSelector: vi.fn(),
  };

  beforeEach(() => {
    mockEligibilityState.value = undefined;
    eligibilityQueryArgs.length = 0;
  });

  it('adds a New Chatroom navigation command when a callback is provided', () => {
    const onCreateNewChatroom = vi.fn();

    const { result } = renderHook(() =>
      useCommandPaletteCommands({
        ...baseProps,
        onCreateNewChatroom,
      })
    );

    const navigateCommands = result.current.filter((command) => command.category === 'Navigate');

    expect(navigateCommands.map((command) => command.id)).toEqual([
      'nav-switch-chatroom',
      'nav-new-chatroom',
      'nav-go-to-file',
    ]);

    const newChatroomCommand = navigateCommands.find(
      (command) => command.id === 'nav-new-chatroom'
    );
    expect(newChatroomCommand).toMatchObject({
      label: 'New Chatroom',
      keywords: ['new', 'create', 'chatroom', 'new chatroom'],
    });

    newChatroomCommand?.action();
    expect(onCreateNewChatroom).toHaveBeenCalledTimes(1);
  });

  it('matches "New Chatroom" search query via keywords', () => {
    const onCreateNewChatroom = vi.fn();

    const { result } = renderHook(() =>
      useCommandPaletteCommands({
        ...baseProps,
        onCreateNewChatroom,
      })
    );

    const newChatroomCommand = result.current.find((command) => command.id === 'nav-new-chatroom');

    expect(newChatroomCommand).toBeDefined();
    expect(
      fuzzyFilter('New Chatroom', 'New Chatroom', newChatroomCommand?.keywords)
    ).toBeGreaterThan(0);
  });

  it('omits the New Chatroom command when no callback is provided', () => {
    const { result } = renderHook(() => useCommandPaletteCommands(baseProps));

    expect(result.current.some((command) => command.id === 'nav-new-chatroom')).toBe(false);
  });

  it('adds a Go to Machines navigation command when a callback is provided', () => {
    const onGoToMachines = vi.fn();

    const { result } = renderHook(() =>
      useCommandPaletteCommands({
        ...baseProps,
        onGoToMachines,
      })
    );

    const command = result.current.find((candidate) => candidate.id === 'nav-go-to-machines');
    expect(command).toMatchObject({
      label: 'Go to Machines',
      category: 'Navigate',
      keywords: ['machines', 'daemon', 'hosts', 'computers'],
    });

    command?.action();
    expect(onGoToMachines).toHaveBeenCalledTimes(1);
  });

  it('omits the Go to Machines command when no callback is provided', () => {
    const { result } = renderHook(() => useCommandPaletteCommands(baseProps));

    expect(result.current.some((command) => command.id === 'nav-go-to-machines')).toBe(false);
  });

  it('adds New Backlog Item command when callback is provided', () => {
    const onCreateBacklogItem = vi.fn();

    const { result } = renderHook(() =>
      useCommandPaletteCommands({
        ...baseProps,
        onCreateBacklogItem,
      })
    );

    const command = result.current.find((command) => command.id === 'action-new-backlog-item');
    expect(command).toMatchObject({
      label: 'New Backlog Item',
      category: 'Actions',
      keywords: expect.arrayContaining(['create', 'backlog', 'new']),
    });

    command?.action();
    expect(onCreateBacklogItem).toHaveBeenCalledTimes(1);
  });

  it('matches "create" search query for New Backlog Item via keywords', () => {
    const onCreateBacklogItem = vi.fn();

    const { result } = renderHook(() =>
      useCommandPaletteCommands({
        ...baseProps,
        onCreateBacklogItem,
      })
    );

    const command = result.current.find((command) => command.id === 'action-new-backlog-item');
    expect(command).toBeDefined();
    expect(command?.keywords).toContain('create');
  });

  describe('Stop All Remote Agents command', () => {
    it('adds Stop All Remote Agents command when handler is provided', () => {
      const onStopAllRemoteAgents = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onStopAllRemoteAgents,
        })
      );

      const agentsCommands = result.current.filter((command) => command.category === 'Agents');
      const stopCommand = agentsCommands.find((command) => command.id === 'agents-stop-all-remote');

      expect(stopCommand).toBeDefined();
      expect(stopCommand).toMatchObject({
        label: 'Agents: Stop All Remote',
        keywords: ['stop', 'remote', 'kill', 'terminate', 'all'],
      });
    });

    it('triggers the handler when Stop All Remote Agents action is called', () => {
      const onStopAllRemoteAgents = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onStopAllRemoteAgents,
        })
      );

      const stopCommand = result.current.find((command) => command.id === 'agents-stop-all-remote');
      stopCommand?.action();

      expect(onStopAllRemoteAgents).toHaveBeenCalledTimes(1);
    });

    it('omits Stop All Remote Agents command when handler is null (during operation)', () => {
      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onStopAllRemoteAgents: null,
        })
      );

      expect(result.current.some((command) => command.id === 'agents-stop-all-remote')).toBe(false);
    });

    it('omits Stop All Remote Agents command when handler is undefined', () => {
      const { result } = renderHook(() => useCommandPaletteCommands(baseProps));

      expect(result.current.some((command) => command.id === 'agents-stop-all-remote')).toBe(false);
    });
  });

  describe('panel-git-diff dedup (Bug #5/#14)', () => {
    it('does not register a global panel-git-diff command in legacy (no workspaceCommands) mode', () => {
      const { result } = renderHook(() => useCommandPaletteCommands(baseProps));

      expect(result.current.some((cmd) => cmd.id === 'panel-git-diff')).toBe(false);
    });

    it('does not register a global panel-git-diff command in multi-workspace mode', () => {
      const workspaceCommands = [
        {
          id: 'ws-abc-git-diff',
          label: 'Git: Show Current Changes',
          category: 'Actions' as const,
          action: vi.fn(),
        },
      ];

      const { result } = renderHook(() =>
        useCommandPaletteCommands({ ...baseProps, workspaceCommands })
      );

      expect(result.current.some((cmd) => cmd.id === 'panel-git-diff')).toBe(false);
    });

    it('keeps a single Git: Show Current Changes when workspaceCommands provide one', () => {
      const workspaceCommands = [
        {
          id: 'ws-abc-git-diff',
          label: 'Git: Show Current Changes',
          category: 'Actions' as const,
          action: vi.fn(),
        },
      ];

      const { result } = renderHook(() =>
        useCommandPaletteCommands({ ...baseProps, workspaceCommands })
      );

      const gitDiffCmds = result.current.filter((cmd) => cmd.label === 'Git: Show Current Changes');
      expect(gitDiffCmds).toHaveLength(1);
    });

    it('still exposes the parent Git Panel entry (panel-git) so users can reach git in legacy mode', () => {
      const { result } = renderHook(() =>
        useCommandPaletteCommands({ ...baseProps, workspaceCommands: [] })
      );
      expect(result.current.some((cmd) => cmd.id === 'panel-git')).toBe(true);
    });
  });

  describe('Start All Remote Agents command', () => {
    it('adds Start All Remote Agents command when handler is provided', () => {
      const onStartAllRemoteAgents = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onStartAllRemoteAgents,
        })
      );

      const agentsCommands = result.current.filter((command) => command.category === 'Agents');
      const startCommand = agentsCommands.find(
        (command) => command.id === 'agents-start-all-remote'
      );

      expect(startCommand).toBeDefined();
      expect(startCommand).toMatchObject({
        label: 'Agents: Start All Remote',
        keywords: ['start', 'remote', 'run', 'launch', 'all'],
      });
    });

    it('triggers the handler when Start All Remote Agents action is called', () => {
      const onStartAllRemoteAgents = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onStartAllRemoteAgents,
        })
      );

      const startCommand = result.current.find(
        (command) => command.id === 'agents-start-all-remote'
      );
      startCommand?.action();

      expect(onStartAllRemoteAgents).toHaveBeenCalledTimes(1);
    });

    it('omits Start All Remote Agents command when handler is null (during operation)', () => {
      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onStartAllRemoteAgents: null,
        })
      );

      expect(result.current.some((command) => command.id === 'agents-start-all-remote')).toBe(
        false
      );
    });
  });

  describe('Agents: Restart by role commands', () => {
    it('adds a restart command per restartable role', () => {
      const onRestartRemoteAgent = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          restartableAgentRoles: ['planner', 'builder'],
          onRestartRemoteAgent,
        })
      );

      const plannerCmd = result.current.find((c) => c.id === 'agents-restart-planner');
      const builderCmd = result.current.find((c) => c.id === 'agents-restart-builder');

      expect(plannerCmd).toMatchObject({
        label: 'Agents: Restart Planner',
        category: 'Agents',
      });
      expect(builderCmd).toMatchObject({
        label: 'Agents: Restart Builder',
        category: 'Agents',
      });

      plannerCmd?.action();
      expect(onRestartRemoteAgent).toHaveBeenCalledWith('planner');
    });

    it('omits per-role restart commands when onRestartRemoteAgent is null', () => {
      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          restartableAgentRoles: ['planner'],
          onRestartRemoteAgent: null,
        })
      );

      expect(result.current.find((c) => c.id === 'agents-restart-planner')).toBeUndefined();
    });

    it('omits per-role restart commands when restartableAgentRoles is empty', () => {
      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          restartableAgentRoles: [],
          onRestartRemoteAgent: vi.fn(),
        })
      );

      expect(result.current.filter((c) => c.id.startsWith('agents-restart-'))).toHaveLength(0);
    });
  });

  describe('favorited runnable commands', () => {
    it('registers favorites with showOutputInline and script for streaming output modal', () => {
      const runnableCommands = [{ name: 'dev', script: 'pnpm dev', source: 'package.json' }];

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          runnableCommands,
        })
      );

      const fav = result.current.find((c) => c.id === 'fav-dev');
      expect(fav).toBeDefined();
      expect(fav).toMatchObject({
        label: 'dev',
        showOutputInline: true,
        script: 'pnpm dev',
      });
    });
  });

  describe('Create Command actions', () => {
    it('adds Chatroom: Create Command and User: Create Command when onCreateCommand is provided', () => {
      const onCreateCommand = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onCreateCommand,
        })
      );

      const createChatroomCmd = result.current.find(
        (c) => c.id === 'action-create-chatroom-command'
      );
      const createUserCmd = result.current.find((c) => c.id === 'action-create-user-command');

      expect(createChatroomCmd).toBeDefined();
      expect(createChatroomCmd).toMatchObject({
        label: 'Chatroom: Create Command',
        keywords: expect.arrayContaining(['chatroom', 'local']),
      });

      expect(createUserCmd).toBeDefined();
      expect(createUserCmd).toMatchObject({
        label: 'User: Create Command',
        keywords: expect.arrayContaining(['user', 'global', 'personal']),
      });
    });

    it('Chatroom: Create Command calls onCreateCommand("chatroom")', () => {
      const onCreateCommand = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onCreateCommand,
        })
      );

      const cmd = result.current.find((c) => c.id === 'action-create-chatroom-command');
      cmd?.action();
      expect(onCreateCommand).toHaveBeenCalledWith('chatroom');
    });

    it('User: Create Command calls onCreateCommand("user")', () => {
      const onCreateCommand = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onCreateCommand,
        })
      );

      const cmd = result.current.find((c) => c.id === 'action-create-user-command');
      cmd?.action();
      expect(onCreateCommand).toHaveBeenCalledWith('user');
    });

    it('omits create commands when onCreateCommand is not provided', () => {
      const { result } = renderHook(() => useCommandPaletteCommands(baseProps));

      expect(result.current.some((c) => c.id === 'action-create-chatroom-command')).toBe(false);
      expect(result.current.some((c) => c.id === 'action-create-user-command')).toBe(false);
    });
  });

  describe('Saved command palette labels', () => {
    it('includes scope suffix in saved command labels', () => {
      const savedCommands = [
        {
          _id: 'cmd-1' as any,
          type: 'prompt' as const,
          scope: 'user' as const,
          name: 'My Global',
          prompt: 'hello',
        },
        {
          _id: 'cmd-2' as any,
          type: 'prompt' as const,
          scope: 'chatroom' as const,
          name: 'My Local',
          prompt: 'world',
        },
      ];

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          savedCommands,
          onExecuteSavedCommand: vi.fn(),
        })
      );

      const cmd1 = result.current.find((c) => c.id === 'saved-cmd-cmd-1');
      const cmd2 = result.current.find((c) => c.id === 'saved-cmd-cmd-2');

      expect(cmd1?.label).toBe('Command: My Global (User)');
      expect(cmd2?.label).toBe('Command: My Local (Chatroom)');
    });

    it('includes scope keywords in saved command entries', () => {
      const savedCommands = [
        {
          _id: 'cmd-user' as any,
          type: 'prompt' as const,
          scope: 'user' as const,
          name: 'Global Cmd',
          prompt: 'hello',
        },
      ];

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          savedCommands,
          onExecuteSavedCommand: vi.fn(),
        })
      );

      const cmd = result.current.find((c) => c.id === 'saved-cmd-cmd-user');
      expect(cmd?.keywords).toEqual(
        expect.arrayContaining(['user', 'global', 'personal', 'all chatrooms'])
      );
    });

    it('adds saved commands when callbacks are provided', () => {
      const savedCommands = [
        {
          _id: 'cmd-abc' as any,
          type: 'prompt' as const,
          scope: 'chatroom' as const,
          name: 'Test Cmd',
          prompt: 'hello',
        },
      ];

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          savedCommands,
          onExecuteSavedCommand: vi.fn(),
          onEditSavedCommand: vi.fn(),
          onDeleteSavedCommand: vi.fn(),
        })
      );

      const cmd = result.current.find((c) => c.id === 'saved-cmd-cmd-abc');
      expect(cmd).toBeDefined();
      expect(cmd?.secondaryActions).toHaveLength(2);
    });
  });

  describe('Chatroom: Refresh Workspace State command', () => {
    it('adds command when handler is provided', () => {
      const onRefreshWorkspaceState = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({ ...baseProps, onRefreshWorkspaceState })
      );

      const cmd = result.current.find((c) => c.id === 'action-refresh-workspace-state');
      expect(cmd).toBeDefined();
      expect(cmd).toMatchObject({
        label: 'Chatroom: Refresh Workspace State',
        keywords: expect.arrayContaining(['refresh', 'workspace', 'sync']),
      });
      expect(cmd?.keywords).toBeDefined();
      expect(cmd?.keywords?.some((k) => k.toLowerCase() === 'pull')).toBe(false);
      expect(fuzzyFilter('Chatroom: Refresh Workspace State', 'pull', cmd?.keywords)).toBe(0);
    });

    it('triggers the handler when the action is called', () => {
      const onRefreshWorkspaceState = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({ ...baseProps, onRefreshWorkspaceState })
      );

      const cmd = result.current.find((c) => c.id === 'action-refresh-workspace-state');
      cmd?.action();
      expect(onRefreshWorkspaceState).toHaveBeenCalledTimes(1);
    });

    it('omits command when handler is not provided', () => {
      const { result } = renderHook(() => useCommandPaletteCommands({ ...baseProps }));
      expect(result.current.some((c) => c.id === 'action-refresh-workspace-state')).toBe(false);
    });
  });

  describe('Machine: Manage AI Gateway command', () => {
    it('adds the legacy command when the callback is provided and matches Gateway search', () => {
      const onManageAIGateway = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onManageAIGateway,
        })
      );

      const command = result.current.find((c) => c.id === 'action-manage-ai-gateway');
      expect(command).toBeDefined();
      expect(command).toMatchObject({
        label: 'Machine: Manage AI Gateway',
        category: 'Actions',
        keywords: expect.arrayContaining(['gateway', 'ai gateway', 'local web', 'daemon']),
      });
      expect(fuzzyFilter(command!.label, 'Gateway', command!.keywords)).toBeGreaterThan(0);

      command?.action();
      expect(onManageAIGateway).toHaveBeenCalledTimes(1);
    });

    it('omits the legacy command when the callback is null or undefined', () => {
      const { result: nullResult } = renderHook(() =>
        useCommandPaletteCommands({ ...baseProps, onManageAIGateway: null })
      );
      expect(nullResult.current.some((c) => c.id === 'action-manage-ai-gateway')).toBe(false);

      const { result: undefinedResult } = renderHook(() => useCommandPaletteCommands(baseProps));
      expect(undefinedResult.current.some((c) => c.id === 'action-manage-ai-gateway')).toBe(false);
    });
  });

  describe('Agentic Search command', () => {
    it('adds agentic search command when callback is provided', () => {
      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onOpenAgenticSearch: vi.fn(),
        })
      );
      const searchCmd = result.current.find((c) => c.id === 'nav-agentic-search');
      expect(searchCmd).toBeDefined();
      expect(searchCmd?.shortcut).toBe('⌘⇧F');
    });

    it('omits agentic search command when callback is not provided', () => {
      const { result } = renderHook(() => useCommandPaletteCommands({ ...baseProps }));
      expect(result.current.some((c) => c.id === 'nav-agentic-search')).toBe(false);
    });
  });

  describe('Preferences: Reset Command Stats', () => {
    beforeEach(() => {
      clearUsage.mockClear();
    });

    it('clears command usage', () => {
      const { result } = renderHook(() => useCommandPaletteCommands(baseProps));

      const command = result.current.find((c) => c.id === 'action-reset-command-stats');
      expect(command).toMatchObject({
        label: 'Preferences: Reset Command Stats',
        category: 'Preferences',
      });

      command?.action();
      expect(clearUsage).toHaveBeenCalledTimes(1);
    });
  });

  describe('GitHub pull request view commands', () => {
    it('adds both PR view commands with labels and invokes their callbacks once', () => {
      const onViewAllGitHubPullRequests = vi.fn();
      const onViewReviewRequestedGitHubPullRequests = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onViewAllGitHubPullRequests,
          onViewReviewRequestedGitHubPullRequests,
        })
      );

      const allPrs = result.current.find((c) => c.id === 'action-view-all-github-prs');
      expect(allPrs?.label).toBe('Github: View All Pull Requests');
      expect(allPrs?.blacklistKey).toBeUndefined();

      const reviewRequested = result.current.find(
        (c) => c.id === 'action-view-review-requested-github-prs'
      );
      expect(reviewRequested?.label).toBe('Github: View Pull Requests Pending My Review');
      expect(reviewRequested?.blacklistKey).toBeUndefined();

      allPrs?.action();
      expect(onViewAllGitHubPullRequests).toHaveBeenCalledTimes(1);

      reviewRequested?.action();
      expect(onViewReviewRequestedGitHubPullRequests).toHaveBeenCalledTimes(1);
    });

    it('omits both PR view commands when callbacks are null', () => {
      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onViewAllGitHubPullRequests: null,
          onViewReviewRequestedGitHubPullRequests: null,
        })
      );

      const ids = result.current.map((c) => c.id);
      expect(ids).not.toContain('action-view-all-github-prs');
      expect(ids).not.toContain('action-view-review-requested-github-prs');
    });

    it.each([
      { query: 'pr', allPrs: true, reviewRequested: true },
      { query: 'pull request', allPrs: true, reviewRequested: true },
      { query: 'all', allPrs: true, reviewRequested: false },
      { query: 'review', allPrs: false, reviewRequested: true },
      { query: 'pending', allPrs: false, reviewRequested: true },
      { query: 'review requested', allPrs: false, reviewRequested: true },
    ])('routes "$query" to the intended PR command only', ({ query, allPrs, reviewRequested }) => {
      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onViewAllGitHubPullRequests: vi.fn(),
          onViewReviewRequestedGitHubPullRequests: vi.fn(),
        })
      );

      const allItem = result.current.find((c) => c.id === 'action-view-all-github-prs');
      const reviewItem = result.current.find(
        (c) => c.id === 'action-view-review-requested-github-prs'
      );
      expect(allItem).toBeDefined();
      expect(reviewItem).toBeDefined();

      const allScore = fuzzyFilter(allItem!.label, query, allItem!.keywords);
      const reviewScore = fuzzyFilter(reviewItem!.label, query, reviewItem!.keywords);

      expect(allScore > 0).toBe(allPrs);
      expect(reviewScore > 0).toBe(reviewRequested);
    });
  });

  describe('New Ephemeral Chatroom command', () => {
    const eligible = {
      eligible: true,
      parentChatroomId: 'chatroom-1',
      targetHostId: 'host-1',
      sourceMachineId: 'machine-1',
      sourceWorkingDir: '/work',
    };

    it('places an enabled row directly after New Chatroom', () => {
      mockEligibilityState.value = eligible;
      const onOpenNewEphemeralChatroomDialog = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onCreateNewChatroom: vi.fn(),
          currentChatroomId: 'chatroom-1',
          onOpenNewEphemeralChatroomDialog,
        })
      );

      const navigate = result.current.filter((command) => command.category === 'Navigate');
      expect(navigate.map((command) => command.id)).toEqual([
        'nav-switch-chatroom',
        'nav-new-chatroom',
        'nav-new-ephemeral-chatroom',
        'nav-go-to-file',
      ]);

      const row = navigate.find((command) => command.id === 'nav-new-ephemeral-chatroom');
      expect(row).toMatchObject({
        label: 'New Ephemeral Chatroom',
        category: 'Navigate',
        keywords: ['new', 'create', 'chatroom', 'ephemeral', 'disposable', 'copy'],
      });
      expect(row?.disabled).toBe(false);
      expect(row?.detail).toBeUndefined();

      row?.action();
      expect(onOpenNewEphemeralChatroomDialog).toHaveBeenCalledTimes(1);
    });

    it('is absent when no chatroom is open', () => {
      mockEligibilityState.value = eligible;

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onCreateNewChatroom: vi.fn(),
          currentChatroomId: null,
          onOpenNewEphemeralChatroomDialog: vi.fn(),
        })
      );

      expect(result.current.some((command) => command.id === 'nav-new-ephemeral-chatroom')).toBe(
        false
      );
    });

    it('is absent while eligibility loads', () => {
      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onCreateNewChatroom: vi.fn(),
          currentChatroomId: 'chatroom-1',
          onOpenNewEphemeralChatroomDialog: vi.fn(),
        })
      );

      expect(result.current.some((command) => command.id === 'nav-new-ephemeral-chatroom')).toBe(
        false
      );
    });

    it('is absent when the addressed chatroom has no owned main parent', () => {
      mockEligibilityState.value = {
        eligible: false,
        reason: 'not-main',
        parentChatroomId: 'child-1',
      };

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onCreateNewChatroom: vi.fn(),
          currentChatroomId: 'child-1',
          onOpenNewEphemeralChatroomDialog: vi.fn(),
        })
      );

      expect(result.current.some((command) => command.id === 'nav-new-ephemeral-chatroom')).toBe(
        false
      );
    });

    it('shows an enabled row inside an ephemeral chatroom and opens the dialog', () => {
      mockEligibilityState.value = eligible;
      const onOpenNewEphemeralChatroomDialog = vi.fn();

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onCreateNewChatroom: vi.fn(),
          currentChatroomId: 'child-1',
          onOpenNewEphemeralChatroomDialog,
        })
      );

      // The open ephemeral chatroom id is the address the backend resolves.
      expect(eligibilityQueryArgs.at(-1)).toEqual({ parentChatroomId: 'child-1' });
      const row = result.current.find((command) => command.id === 'nav-new-ephemeral-chatroom');
      expect(row).toMatchObject({ label: 'New Ephemeral Chatroom', disabled: false });
      expect(row?.detail).toBeUndefined();
      row?.action();
      expect(onOpenNewEphemeralChatroomDialog).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['workspace-missing', 'This chatroom has no workspace to copy.'],
      ['host-offline', 'The workspace host is offline.'],
      ['host-unbound', 'The workspace host does not report its machine id.'],
    ])('shows %s as a disabled row with its reason', (reason, detail) => {
      mockEligibilityState.value = {
        eligible: false,
        reason,
        parentChatroomId: 'chatroom-1',
      };

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          onCreateNewChatroom: vi.fn(),
          currentChatroomId: 'chatroom-1',
          onOpenNewEphemeralChatroomDialog: vi.fn(),
        })
      );

      const row = result.current.find((command) => command.id === 'nav-new-ephemeral-chatroom');
      expect(row).toMatchObject({ disabled: true, detail });
    });
  });

  describe('ephemeral chatroom saved commands', () => {
    const makeSavedCommand = (input: {
      _id: string;
      scope: 'chatroom' | 'user';
      name: string;
    }) => ({
      _id: input._id as any,
      type: 'prompt' as const,
      scope: input.scope,
      name: input.name,
      prompt: `${input.name} prompt`,
    });

    it('keeps main-chatroom and user rows, both create rows, and Edit and Delete secondary actions in an ephemeral chatroom', () => {
      const onExecuteSavedCommand = vi.fn();
      const onEditSavedCommand = vi.fn();
      const onDeleteSavedCommand = vi.fn();
      const onCreateCommand = vi.fn();
      const savedCommands = [
        makeSavedCommand({ _id: 'cmd-local', scope: 'chatroom', name: 'My Local' }),
        makeSavedCommand({ _id: 'cmd-global', scope: 'user', name: 'My Global' }),
      ];

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          savedCommands,
          onExecuteSavedCommand,
          onEditSavedCommand,
          onDeleteSavedCommand,
          onCreateCommand,
        })
      );

      const localRow = result.current.find((c) => c.id === 'saved-cmd-cmd-local');
      const globalRow = result.current.find((c) => c.id === 'saved-cmd-cmd-global');

      expect(localRow?.label).toBe('Command: My Local (Chatroom)');
      expect(globalRow?.label).toBe('Command: My Global (User)');

      for (const row of [localRow, globalRow]) {
        expect(row?.secondaryActions?.map((action) => action.label)).toEqual(['Edit', 'Delete']);
      }

      localRow?.secondaryActions?.find((action) => action.label === 'Edit')?.action();
      expect(onEditSavedCommand).toHaveBeenCalledWith(savedCommands[0]);

      localRow?.secondaryActions?.find((action) => action.label === 'Delete')?.action();
      expect(onDeleteSavedCommand).toHaveBeenCalledWith('cmd-local', 'My Local');

      const createChatroomRow = result.current.find(
        (c) => c.id === 'action-create-chatroom-command'
      );
      expect(createChatroomRow?.label).toBe('Chatroom: Create Command');
      createChatroomRow?.action();
      expect(onCreateCommand).toHaveBeenCalledWith('chatroom');

      const createUserRow = result.current.find((c) => c.id === 'action-create-user-command');
      expect(createUserRow?.label).toBe('User: Create Command');
      createUserRow?.action();
      expect(onCreateCommand).toHaveBeenCalledWith('user');
    });

    it("swaps only the armed row's Delete action to Confirm?", () => {
      const onExecuteSavedCommand = vi.fn();
      const onEditSavedCommand = vi.fn();
      const onDeleteSavedCommand = vi.fn();
      const savedCommands = [
        makeSavedCommand({ _id: 'cmd-a', scope: 'chatroom', name: 'Alpha' }),
        makeSavedCommand({ _id: 'cmd-b', scope: 'chatroom', name: 'Beta' }),
      ];

      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          savedCommands,
          onExecuteSavedCommand,
          onEditSavedCommand,
          onDeleteSavedCommand,
          confirmingDeleteCommandId: 'cmd-a',
        })
      );

      const rowA = result.current.find((c) => c.id === 'saved-cmd-cmd-a');
      const rowB = result.current.find((c) => c.id === 'saved-cmd-cmd-b');
      expect(rowA?.secondaryActions?.map((action) => action.label)).toEqual(['Edit', 'Confirm?']);
      expect(rowB?.secondaryActions?.map((action) => action.label)).toEqual(['Edit', 'Delete']);

      rowA?.secondaryActions?.find((action) => action.label === 'Confirm?')?.action();
      expect(onDeleteSavedCommand).toHaveBeenCalledWith('cmd-a', 'Alpha');
      rowB?.secondaryActions?.find((action) => action.label === 'Delete')?.action();
      expect(onDeleteSavedCommand).toHaveBeenCalledWith('cmd-b', 'Beta');
    });

    it('shows both create rows when the main chatroom has no saved commands', () => {
      const onCreateCommand = vi.fn();
      const { result } = renderHook(() =>
        useCommandPaletteCommands({
          ...baseProps,
          savedCommands: [],
          onCreateCommand,
        })
      );

      expect(result.current.some((c) => c.id.startsWith('saved-cmd-'))).toBe(false);
      expect(result.current.find((c) => c.id === 'action-create-chatroom-command')?.label).toBe(
        'Chatroom: Create Command'
      );
      expect(result.current.find((c) => c.id === 'action-create-user-command')?.label).toBe(
        'User: Create Command'
      );
    });
  });
});
