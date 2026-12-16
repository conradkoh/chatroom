import { describe, expect, it } from 'vitest';

import {
  workspaceCommandBlacklistKey,
  parseWorkspaceCommandBlacklistKeyFromId,
} from './workspaceCommandBlacklistKey';

describe('workspaceCommandBlacklistKey', () => {
  it('returns ws-{action}', () => {
    expect(workspaceCommandBlacklistKey('git-pull')).toBe('ws-git-pull');
  });

  it('returns ws-view-all-prs and ws-view-review-requested-prs keys', () => {
    expect(workspaceCommandBlacklistKey('view-all-prs')).toBe('ws-view-all-prs');
    expect(workspaceCommandBlacklistKey('view-review-requested-prs')).toBe(
      'ws-view-review-requested-prs'
    );
  });

  it('returns ws-manage-ai-gateway key', () => {
    expect(workspaceCommandBlacklistKey('manage-ai-gateway')).toBe('ws-manage-ai-gateway');
  });
});

describe('parseWorkspaceCommandBlacklistKeyFromId', () => {
  it('parses legacy workspace id with short id segment', () => {
    expect(parseWorkspaceCommandBlacklistKeyFromId('ws-abc123-git-pull')).toBe('ws-git-pull');
  });

  it('parses workspace id with machineId::path and hyphens in path', () => {
    const a = parseWorkspaceCommandBlacklistKeyFromId(
      'ws-abc::/Users/foo/my-project/repo-git-pull'
    );
    expect(a).toBe('ws-git-pull');
  });

  it('different workspace ids for same action produce same key', () => {
    const a = parseWorkspaceCommandBlacklistKeyFromId('ws-m1::/Users/foo/my-project/repo-git-pull');
    const b = parseWorkspaceCommandBlacklistKeyFromId('ws-m2::/Users/bar/other-repo-git-pull');
    expect(a).toBe(b);
  });

  it('parses open-github-desktop with hyphens in path', () => {
    expect(parseWorkspaceCommandBlacklistKeyFromId('ws-abc::/path-open-github-desktop')).toBe(
      'ws-open-github-desktop'
    );
  });

  it('passes through already-semantic keys', () => {
    expect(parseWorkspaceCommandBlacklistKeyFromId('ws-git-pull')).toBe('ws-git-pull');
  });

  it('returns null for built-in commands', () => {
    expect(parseWorkspaceCommandBlacklistKeyFromId('nav-go-to-file')).toBeNull();
  });

  it('returns null for saved commands', () => {
    expect(parseWorkspaceCommandBlacklistKeyFromId('saved-cmd-id1')).toBeNull();
  });

  it('parses the new PR action ids to their semantic keys', () => {
    expect(parseWorkspaceCommandBlacklistKeyFromId('ws-abc::/Users/foo/my-repo-view-all-prs')).toBe(
      'ws-view-all-prs'
    );
    expect(
      parseWorkspaceCommandBlacklistKeyFromId(
        'ws-abc::/Users/foo/my-repo-view-review-requested-prs'
      )
    ).toBe('ws-view-review-requested-prs');
  });

  it('does not map view-review-requested-prs to the review-prs key', () => {
    expect(
      parseWorkspaceCommandBlacklistKeyFromId(
        'ws-abc::/Users/foo/my-repo-view-review-requested-prs'
      )
    ).not.toBe('ws-review-prs');
  });

  it('parses manage-ai-gateway workspace ids to ws-manage-ai-gateway', () => {
    expect(parseWorkspaceCommandBlacklistKeyFromId('ws-abc::/workspace-manage-ai-gateway')).toBe(
      'ws-manage-ai-gateway'
    );
  });
});
