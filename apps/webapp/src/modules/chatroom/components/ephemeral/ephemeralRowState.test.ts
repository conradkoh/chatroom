import type { ChatroomActivityStatus } from '@workspace/shared/domain/chatroom-activity-status';
import { describe, expect, it } from 'vitest';

import {
  MASKED_BRANCH,
  formatBranchLabel,
  getEphemeralChildBranch,
  getEphemeralChildRowModel,
  getMainChatroomBranch,
  orderEphemeralChildren,
  resolveEphemeralChildDisplayName,
  splitEphemeralListing,
} from './ephemeralRowState';
import type { EphemeralChild } from './types';

function child(overrides: Partial<EphemeralChild> = {}): EphemeralChild {
  const completed = overrides.completed ?? false;
  return {
    chatroomId: 'child-1' as EphemeralChild['chatroomId'],
    name: 'Alpha copy',
    type: 'ephemeral',
    phase: 'preparing',
    missingParent: false,
    completed,
    archived: completed,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    createdAt: 1,
    ...overrides,
  };
}

function rowModel(
  childValue: EphemeralChild,
  activityStatus: ChatroomActivityStatus | undefined,
  privacyModeActive = true,
  parentDisplayName?: string
) {
  return getEphemeralChildRowModel(
    childValue,
    activityStatus,
    privacyModeActive,
    parentDisplayName
  );
}

describe('resolveEphemeralChildDisplayName', () => {
  it('composes the child name from the parent display name and the remembered branch', () => {
    expect(
      resolveEphemeralChildDisplayName(
        {
          name: 'fix-login',
          branch: 'main',
          rememberedBranch: 'fix-login',
          effectiveSensitive: false,
          missingParent: false,
          parentDisplayName: 'my-project',
        },
        true
      )
    ).toEqual({ displayName: 'my-project · fix-login', composed: true });
  });

  it('uses the live branch when no remembered branch exists', () => {
    expect(
      resolveEphemeralChildDisplayName(
        {
          name: 'fix-login',
          branch: 'main',
          effectiveSensitive: false,
          missingParent: false,
          parentDisplayName: 'my-project',
        },
        true
      ).displayName
    ).toBe('my-project · main');
  });

  it('falls back to the own name for a missing parent, no branch part, or detached head', () => {
    const base = {
      name: 'fix-login',
      branch: 'main',
      rememberedBranch: 'fix-login',
      effectiveSensitive: false,
      missingParent: false,
      parentDisplayName: 'my-project',
    };
    expect(
      resolveEphemeralChildDisplayName({ ...base, parentDisplayName: undefined }, true).displayName
    ).toBe('fix-login');
    expect(
      resolveEphemeralChildDisplayName({ ...base, missingParent: true }, true).displayName
    ).toBe('fix-login');
    expect(resolveEphemeralChildDisplayName({ ...base, branch: 'HEAD' }, true).displayName).toBe(
      'my-project · fix-login'
    );
    expect(
      resolveEphemeralChildDisplayName(
        { ...base, rememberedBranch: undefined, branch: 'HEAD' },
        true
      ).displayName
    ).toBe('fix-login');
    expect(
      resolveEphemeralChildDisplayName(
        { ...base, name: undefined, branch: undefined, rememberedBranch: undefined },
        true
      ).displayName
    ).toBe('Ephemeral chatroom');
  });

  it('masks only the branch part while the mask rule applies', () => {
    const sensitive = {
      name: 'fix-login',
      branch: 'main',
      rememberedBranch: 'fix-login',
      effectiveSensitive: true,
      missingParent: false,
      parentDisplayName: 'my-project',
    };
    expect(resolveEphemeralChildDisplayName(sensitive, true).displayName).toBe(
      `my-project · ${MASKED_BRANCH}`
    );
    expect(resolveEphemeralChildDisplayName(sensitive, false).displayName).toBe(
      'my-project · fix-login'
    );
  });

  it('keeps a present parent with no name as Chatroom', () => {
    expect(
      resolveEphemeralChildDisplayName(
        {
          name: 'fix-login',
          branch: 'main',
          effectiveSensitive: false,
          missingParent: false,
          parentDisplayName: 'Chatroom',
        },
        true
      ).displayName
    ).toBe('Chatroom · main');
  });

  it('never composes a partial name', () => {
    expect(
      resolveEphemeralChildDisplayName(
        {
          name: 'fix-login',
          branch: 'HEAD',
          effectiveSensitive: false,
          missingParent: false,
          parentDisplayName: 'my-project',
        },
        true
      )
    ).toEqual({ displayName: 'fix-login', composed: false });
  });
});

describe('getEphemeralChildBranch', () => {
  it('never adds a previous clause to a child branch label', () => {
    expect(
      getEphemeralChildBranch(
        child({
          completed: false,
          phase: 'ready',
          branch: 'main',
          rememberedBranch: 'fix-login',
          defaultBranch: 'main',
        }),
        true
      )
    ).toBe('main');
  });
});

describe('getEphemeralChildRowModel', () => {
  it('maps a ready child to the activity dot and no word', () => {
    const model = rowModel(child({ phase: 'ready' }), 'working');

    expect(model.indicatorClassName).toContain('bg-chatroom-status-info');
    expect(model.word).toBeNull();
    expect(model.navigable).toBe(true);
    expect(model.showAgentControls).toBe(true);
  });

  it('maps preparing and starting to the amber pulse', () => {
    for (const phase of ['preparing', 'starting'] as const) {
      const model = rowModel(child({ phase }), 'working');

      expect(model.indicatorClassName).toContain('bg-chatroom-status-warning');
      expect(model.indicatorClassName).toContain('animate-chatroom-status-pulse');
      expect(model.showAgentControls).toBe(false);
      expect(model.navigable).toBe(true);
    }
  });

  it('opens preparing, starting, failed, ready and completed rows and keeps deleting and delete-failed closed', () => {
    for (const phase of ['preparing', 'starting', 'failed', 'ready'] as const) {
      expect(rowModel(child({ phase }), undefined).navigable).toBe(true);
    }
    for (const phase of ['deleting', 'delete-failed'] as const) {
      expect(rowModel(child({ phase }), undefined).navigable).toBe(false);
    }
    expect(rowModel(child({ completed: true, phase: 'deleting' }), undefined).navigable).toBe(true);
  });

  it('shows credential warnings below starting and ready rows but keeps failures first', () => {
    const ready = rowModel(
      child({ phase: 'ready', credentialWarning: 'gh-unauthenticated' }),
      undefined
    );
    expect(ready.note).toEqual({
      kind: 'warning',
      testId: 'ephemeral-child-credential-warning',
      text: 'GitHub CLI is not signed in on the host',
    });

    const starting = rowModel(
      child({ phase: 'starting', credentialWarning: 'git-missing' }),
      undefined
    );
    expect(starting.note?.text).toBe('Git is not installed on the host');

    const failed = rowModel(
      child({
        phase: 'failed',
        errorCategory: 'workspace-copy-failed',
        credentialWarning: 'gh-unauthenticated',
      }),
      undefined
    );
    expect(failed.note).toEqual({
      kind: 'failure',
      testId: 'ephemeral-child-failure',
      text: 'Workspace copy failed',
    });

    const legacyFailed = rowModel(child({ phase: 'failed' }), undefined);
    expect(legacyFailed.note).toEqual({
      kind: 'failure',
      testId: 'ephemeral-child-failure',
      text: 'Setup failed',
    });
  });

  it('maps failed and delete-failed to red with their note', () => {
    const failed = rowModel(
      child({
        phase: 'failed',
        errorCategory: 'host-lost',
        failedStep: 'copy-workspace',
      }),
      undefined
    );
    expect(failed.indicatorClassName).toContain('bg-chatroom-status-error');
    expect(failed.note).toEqual({
      kind: 'failure',
      testId: 'ephemeral-child-failure',
      text: 'Host lost · Copy the workspace',
    });
    expect(failed.showRetrySetup).toBe(true);

    const deleteFailed = rowModel(
      child({ phase: 'delete-failed', deleteError: 'host-offline' }),
      undefined
    );
    expect(deleteFailed.indicatorClassName).toContain('bg-chatroom-status-error');
    expect(deleteFailed.note?.text).toBe('Host is not connected. Start it, then retry.');
    expect(deleteFailed.showRetryDelete).toBe(true);
    expect(deleteFailed.showRetrySetup).toBe(false);
  });

  it('maps deleting to the amber pulse with no menu', () => {
    const model = rowModel(child({ phase: 'deleting' }), undefined);

    expect(model.indicatorClassName).toContain('bg-chatroom-status-warning');
    expect(model.hasMenu).toBe(false);
    expect(model.menu).toEqual({
      canToggleRead: false,
      canComplete: false,
      canRetryCleanup: false,
      canMarkSensitive: false,
      canRename: false,
    });
    expect(model.note).toBeNull();
    expect(model.navigable).toBe(false);
  });

  it('lets the completed flag win over a delete phase and hides both normal menu items', () => {
    const model = rowModel(
      child({ phase: 'delete-failed', completed: true, deleteError: 'host-offline' }),
      'completed'
    );

    expect(model.completed).toBe(true);
    expect(model.navigable).toBe(true);
    expect(model.word).toBe('Completed');
    expect(model.indicatorClassName).toContain('bg-chatroom-text-muted');
    expect(model.indicatorClassName).not.toContain('animate-chatroom-status-pulse');
    expect(model.showRetryDelete).toBe(false);
    expect(model.showAgentControls).toBe(false);
    expect(model.menu.canToggleRead).toBe(false);
    expect(model.menu.canComplete).toBe(false);
    expect(model.menu.canMarkSensitive).toBe(true);
    expect(model.hasMenu).toBe(true);
  });

  it('shows the pending and failed cleanup notes for a completed child', () => {
    const pending = rowModel(
      child({ completed: true, phase: 'deleting', cleanupState: 'pending' }),
      undefined
    );
    expect(pending.note).toEqual({
      kind: 'cleanup',
      testId: 'ephemeral-child-cleanup',
      cleanupState: 'pending',
      text: 'Removing the copied workspace…',
    });

    const failed = rowModel(
      child({
        completed: true,
        phase: 'delete-failed',
        cleanupState: 'failed',
        deleteError: 'host-lost',
      }),
      undefined
    );
    expect(failed.note).toEqual({
      kind: 'cleanup',
      testId: 'ephemeral-child-cleanup',
      cleanupState: 'failed',
      text: 'The copied workspace was not removed. The host stopped responding.',
    });
    expect(failed.note?.text).not.toContain('host-lost');

    const finished = rowModel(child({ completed: true }), undefined);
    expect(finished.note).toBeNull();
  });

  it('offers the cleanup retry only when the completed cleanup failed', () => {
    const failed = rowModel(child({ completed: true, cleanupState: 'failed' }), undefined);
    expect(failed.menu.canRetryCleanup).toBe(true);
    expect(failed.hasMenu).toBe(true);

    const pending = rowModel(child({ completed: true, cleanupState: 'pending' }), undefined);
    expect(pending.menu.canRetryCleanup).toBe(false);
    // The completed row still offers the sensitive item.
    expect(pending.menu.canMarkSensitive).toBe(true);
    expect(pending.hasMenu).toBe(true);
  });

  it('offers no agent controls outside a ready, non-completed child', () => {
    for (const phase of ['preparing', 'starting', 'failed', 'deleting', 'delete-failed'] as const) {
      expect(rowModel(child({ phase }), 'working').showAgentControls).toBe(false);
    }
    expect(rowModel(child({ phase: 'ready', completed: true }), 'working').showAgentControls).toBe(
      false
    );
  });

  it('falls back to the loading dot when the status is undefined', () => {
    const model = rowModel(child({ phase: 'ready' }), undefined);

    expect(model.indicatorClassName).toContain('bg-chatroom-text-muted');
    expect(model.indicatorClassName).toContain('opacity-40');
  });

  it('shows the branch for ready, failed, deleting and delete-failed rows', () => {
    for (const phase of ['ready', 'failed', 'deleting', 'delete-failed'] as const) {
      const model = rowModel(child({ phase, branch: 'feat/invoices' }), undefined);
      expect(model.branch).toBe('feat/invoices');
    }
  });

  it('omits the branch for completed, preparing and starting rows', () => {
    expect(
      rowModel(child({ phase: 'ready', completed: true, branch: 'feat/invoices' }), undefined)
        .branch
    ).toBeNull();
    for (const phase of ['preparing', 'starting'] as const) {
      expect(rowModel(child({ phase, branch: 'feat/invoices' }), undefined).branch).toBeNull();
    }
  });

  it('maps a detached head to detached HEAD and keeps an unknown branch null', () => {
    expect(rowModel(child({ phase: 'ready', branch: 'HEAD' }), undefined).branch).toBe(
      'detached HEAD'
    );
    expect(rowModel(child({ phase: 'ready', branch: '   ' }), undefined).branch).toBeNull();
    expect(rowModel(child({ phase: 'ready' }), undefined).branch).toBeNull();
  });

  it('masks a sensitive branch only while privacy mode is on', () => {
    const sensitive = child({
      phase: 'ready',
      branch: 'feat/invoices',
      effectiveSensitive: true,
    });
    expect(rowModel(sensitive, undefined, true).branch).toBe(MASKED_BRANCH);
    expect(rowModel(sensitive, undefined, false).branch).toBe('feat/invoices');

    const plain = child({
      phase: 'ready',
      branch: 'feat/invoices',
      effectiveSensitive: false,
    });
    expect(rowModel(plain, undefined, true).branch).toBe('feat/invoices');
    expect(rowModel(plain, undefined, false).branch).toBe('feat/invoices');
  });

  it('keeps mapping masked HEAD to the mask and masked blank input to null', () => {
    expect(
      rowModel(child({ phase: 'ready', branch: 'HEAD', effectiveSensitive: true }), undefined, true)
        .branch
    ).toBe(MASKED_BRANCH);
    expect(
      rowModel(
        child({ phase: 'ready', branch: 'HEAD', effectiveSensitive: true }),
        undefined,
        false
      ).branch
    ).toBe('detached HEAD');
    expect(
      rowModel(child({ phase: 'ready', branch: '   ', effectiveSensitive: true }), undefined, true)
        .branch
    ).toBeNull();
  });

  it('keeps completed and pre-copy masked rows without a branch line', () => {
    expect(
      rowModel(
        child({
          phase: 'ready',
          completed: true,
          branch: 'feat/invoices',
          effectiveSensitive: true,
        }),
        undefined,
        true
      ).branch
    ).toBeNull();
    for (const phase of ['preparing', 'starting'] as const) {
      expect(
        rowModel(
          child({ phase, branch: 'feat/invoices', effectiveSensitive: true }),
          undefined,
          true
        ).branch
      ).toBeNull();
    }
  });

  it('offers the sensitive item on every non-completed row except deleting and delete-failed', () => {
    for (const phase of ['preparing', 'starting', 'ready', 'failed'] as const) {
      const model = rowModel(child({ phase }), undefined);
      expect(model.menu.canMarkSensitive).toBe(true);
      expect(model.hasMenu).toBe(true);
    }

    for (const phase of ['deleting', 'delete-failed'] as const) {
      const model = rowModel(child({ phase }), undefined);
      expect(model.menu.canMarkSensitive).toBe(false);
      expect(model.hasMenu).toBe(false);
    }
  });

  it('offers the sensitive item on completed rows for every cleanup state', () => {
    for (const completed of [
      child({ completed: true, cleanupState: 'pending' }),
      child({ completed: true }),
    ]) {
      const model = rowModel(completed, undefined);
      expect(model.menu.canMarkSensitive).toBe(true);
      expect(model.hasMenu).toBe(true);
    }
  });

  it('puts the composed displayed name and the masked branch part in the row model', () => {
    const childValue = child({
      phase: 'ready',
      name: 'fix-login',
      branch: 'main',
      rememberedBranch: 'fix-login',
      effectiveSensitive: true,
    });
    const masked = rowModel(childValue, undefined, true, 'my-project');
    expect(masked.displayName).toBe(`my-project · ${MASKED_BRANCH}`);
    expect(masked.branch).toBe(MASKED_BRANCH);

    const unmasked = rowModel(childValue, undefined, false, 'my-project');
    expect(unmasked.displayName).toBe('my-project · fix-login');
    expect(unmasked.branch).toBe('main');
  });

  it('hides Rename while the name is composed and keeps it in the fallback', () => {
    const childValue = child({
      phase: 'ready',
      name: 'fix-login',
      branch: 'main',
      rememberedBranch: 'fix-login',
    });
    expect(rowModel(childValue, undefined, true, 'my-project').menu.canRename).toBe(false);
    expect(rowModel(childValue, undefined, true, undefined).menu.canRename).toBe(true);
  });
});

describe('orderEphemeralChildren', () => {
  it('keeps active children in query order and appends completed children', () => {
    const ready = child({ chatroomId: 'ready' as EphemeralChild['chatroomId'], phase: 'ready' });
    const completedNew = child({
      chatroomId: 'completed-new' as EphemeralChild['chatroomId'],
      completed: true,
      createdAt: 3,
    });
    const preparing = child({ chatroomId: 'preparing' as EphemeralChild['chatroomId'] });
    const completedOld = child({
      chatroomId: 'completed-old' as EphemeralChild['chatroomId'],
      completed: true,
      createdAt: 2,
    });

    expect(
      orderEphemeralChildren([completedNew, ready, completedOld, preparing]).map(
        (entry) => entry.chatroomId
      )
    ).toEqual(['ready', 'preparing', 'completed-new', 'completed-old']);
  });

  it('keeps completed order stable', () => {
    const completedOne = child({
      chatroomId: 'one' as EphemeralChild['chatroomId'],
      completed: true,
    });
    const completedTwo = child({
      chatroomId: 'two' as EphemeralChild['chatroomId'],
      completed: true,
    });

    expect(
      orderEphemeralChildren([completedTwo, completedOne]).map((entry) => entry.chatroomId)
    ).toEqual(['two', 'one']);
  });

  it('returns the same array contents when nothing is completed', () => {
    const children = [
      child({ chatroomId: 'one' as EphemeralChild['chatroomId'], phase: 'ready' }),
      child({ chatroomId: 'two' as EphemeralChild['chatroomId'] }),
    ];

    const ordered = orderEphemeralChildren(children);
    expect(ordered).toEqual(children);
    expect(ordered).not.toBe(children);
  });
});

describe('splitEphemeralListing', () => {
  it('splits active rows from failed-cleanup recovery and keeps query order', () => {
    const activeNew = child({
      chatroomId: 'active-new' as EphemeralChild['chatroomId'],
      createdAt: 4,
    });
    const completedPending = child({
      chatroomId: 'completed-pending' as EphemeralChild['chatroomId'],
      completed: true,
      cleanupState: 'pending',
      createdAt: 3,
    });
    const completedFailedNew = child({
      chatroomId: 'completed-failed-new' as EphemeralChild['chatroomId'],
      completed: true,
      cleanupState: 'failed',
      createdAt: 2,
    });
    const completedFailedOld = child({
      chatroomId: 'completed-failed-old' as EphemeralChild['chatroomId'],
      completed: true,
      cleanupState: 'failed',
      createdAt: 1,
    });

    const split = splitEphemeralListing([
      completedFailedNew,
      completedPending,
      activeNew,
      completedFailedOld,
    ]);

    expect(split.rows.map((entry) => entry.chatroomId)).toEqual(['active-new']);
    expect(split.cleanupRecovery.map((entry) => entry.chatroomId)).toEqual([
      'completed-failed-new',
      'completed-failed-old',
    ]);
  });

  it('returns no recovery items for pending or finished completed cleanup', () => {
    expect(
      splitEphemeralListing([
        child({ completed: true, cleanupState: 'pending' }),
        child({ chatroomId: 'finished' as EphemeralChild['chatroomId'], completed: true }),
      ])
    ).toEqual({ rows: [], cleanupRecovery: [] });
  });

  it('keeps missingParent completed failed children in recovery and out of rows', () => {
    const orphan = child({
      chatroomId: 'orphan' as EphemeralChild['chatroomId'],
      completed: true,
      cleanupState: 'failed',
      missingParent: true,
    });

    expect(splitEphemeralListing([orphan])).toEqual({ rows: [], cleanupRecovery: [orphan] });
  });
});

describe('formatBranchLabel', () => {
  it('pins the one mask literal to six U+2022 bullets', () => {
    expect([...MASKED_BRANCH].map((char) => char.codePointAt(0))).toEqual([
      0x2022, 0x2022, 0x2022, 0x2022, 0x2022, 0x2022,
    ]);
  });

  it('returns a known branch unchanged after trimming', () => {
    expect(formatBranchLabel({ branch: 'feat/invoices' })).toBe('feat/invoices');
    expect(formatBranchLabel({ branch: '  feat/invoices  ' })).toBe('feat/invoices');
  });

  it('maps a raw HEAD branch to detached HEAD', () => {
    expect(formatBranchLabel({ branch: 'HEAD' })).toBe('detached HEAD');
  });

  it('returns null for a missing or blank branch', () => {
    expect(formatBranchLabel({})).toBeNull();
    expect(formatBranchLabel({ branch: undefined })).toBeNull();
    expect(formatBranchLabel({ branch: '' })).toBeNull();
    expect(formatBranchLabel({ branch: '   ' })).toBeNull();
  });

  it('returns the mask for a masked non-empty branch and no part of the branch', () => {
    expect(formatBranchLabel({ branch: 'feat/x' }, true)).toBe(MASKED_BRANCH);
    expect(formatBranchLabel({ branch: 'HEAD' }, true)).toBe(MASKED_BRANCH);
    expect(formatBranchLabel({ branch: 'feat/x' }, true)).not.toContain('feat');
    expect(formatBranchLabel({ branch: 'feat/x' }, true)).not.toContain('HEAD');
  });

  it('keeps the real label when masking is false or absent', () => {
    expect(formatBranchLabel({ branch: 'feat/x' }, false)).toBe('feat/x');
    expect(formatBranchLabel({ branch: 'HEAD' }, false)).toBe('detached HEAD');
  });

  it('returns null for blank input even when masked', () => {
    expect(formatBranchLabel({ branch: undefined }, true)).toBeNull();
    expect(formatBranchLabel({ branch: '' }, true)).toBeNull();
    expect(formatBranchLabel({ branch: '   ' }, true)).toBeNull();
  });

  it('appends the previous clause only for a resting current branch', () => {
    expect(
      formatBranchLabel({
        branch: 'main',
        rememberedBranch: 'feat/invoices',
        defaultBranch: 'main',
      })
    ).toBe('main (previously: feat/invoices)');
    expect(
      formatBranchLabel({
        branch: 'feat/bar',
        rememberedBranch: 'feat/invoices',
        defaultBranch: 'main',
      })
    ).toBe('feat/bar');
    expect(formatBranchLabel({ branch: 'main', rememberedBranch: 'feat/invoices' })).toBe(
      'main (previously: feat/invoices)'
    );
    expect(
      formatBranchLabel({
        branch: 'staging',
        rememberedBranch: 'feat/invoices',
        defaultBranch: 'staging',
      })
    ).toBe('staging (previously: feat/invoices)');
    expect(
      formatBranchLabel({
        branch: 'main',
        rememberedBranch: 'feat/invoices',
        defaultBranch: 'staging',
      })
    ).toBe('main');
    expect(
      formatBranchLabel({ branch: 'main', rememberedBranch: 'master', defaultBranch: 'main' })
    ).toBe('main (previously: master)');
  });

  it('keeps the mask, detached head, and no-previous cases unchanged', () => {
    expect(
      formatBranchLabel(
        { branch: 'main', rememberedBranch: 'feat/invoices', defaultBranch: 'main' },
        true
      )
    ).toBe(MASKED_BRANCH);
    expect(formatBranchLabel({ branch: 'HEAD', rememberedBranch: 'feat/invoices' })).toBe(
      'detached HEAD'
    );
    expect(formatBranchLabel({ branch: '   ' })).toBeNull();
    expect(
      formatBranchLabel({ branch: 'main', rememberedBranch: 'main', defaultBranch: 'main' })
    ).toBe('main');
    expect(formatBranchLabel({ branch: 'main' })).toBe('main');
    expect(
      formatBranchLabel({
        branch: 'main',
        rememberedBranch: 'develop',
        defaultBranch: 'develop',
      })
    ).toBe('main');
  });
});

describe('getMainChatroomBranch', () => {
  it('returns the trimmed branch of a non-sensitive room in both privacy modes', () => {
    expect(getMainChatroomBranch({ branch: 'feat/invoices', sensitive: false }, true)).toBe(
      'feat/invoices'
    );
    expect(getMainChatroomBranch({ branch: '  feat/invoices  ', sensitive: false }, false)).toBe(
      'feat/invoices'
    );
  });

  it('maps a raw HEAD branch to detached HEAD in both privacy modes', () => {
    expect(getMainChatroomBranch({ branch: 'HEAD', sensitive: false }, true)).toBe('detached HEAD');
    expect(getMainChatroomBranch({ branch: 'HEAD', sensitive: true }, false)).toBe('detached HEAD');
  });

  it('returns null for an absent or blank branch in both privacy modes', () => {
    expect(getMainChatroomBranch({ sensitive: false }, true)).toBeNull();
    expect(getMainChatroomBranch({ branch: '', sensitive: true }, false)).toBeNull();
    expect(getMainChatroomBranch({ branch: '   ', sensitive: true }, true)).toBeNull();
  });

  it('masks a sensitive room only while privacy mode is on', () => {
    const label = getMainChatroomBranch({ branch: 'feat/invoices', sensitive: true }, true);
    expect(label).toBe(MASKED_BRANCH);
    expect(label).not.toContain('feat');
    expect(getMainChatroomBranch({ branch: 'HEAD', sensitive: true }, true)).toBe(MASKED_BRANCH);
    expect(getMainChatroomBranch({ branch: 'feat/invoices', sensitive: true }, false)).toBe(
      'feat/invoices'
    );
    expect(getMainChatroomBranch({ branch: 'HEAD', sensitive: true }, false)).toBe('detached HEAD');
  });

  it('returns null for a sensitive room with an unknown branch in both privacy modes', () => {
    expect(getMainChatroomBranch({ sensitive: true }, true)).toBeNull();
    expect(getMainChatroomBranch({ branch: '   ', sensitive: true }, false)).toBeNull();
  });
});
