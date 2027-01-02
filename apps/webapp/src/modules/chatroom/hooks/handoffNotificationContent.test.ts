import { describe, expect, it } from 'vitest';

import {
  buildHandoffNotificationContent,
  type HandoffNotificationContentInput,
} from './handoffNotificationContent';
import { MASKED_BRANCH } from '../components/ephemeral/ephemeralRowState';
import type { HandoffNotificationTarget } from '../context/ChatroomListingContext';

const CHATROOM_ID = 'jd7abc1234567890abcdefghijklmn';

function notificationContent(chatroom: HandoffNotificationContentInput, privacyModeActive = true) {
  return buildHandoffNotificationContent(chatroom, privacyModeActive);
}

function child(
  overrides: Partial<HandoffNotificationContentInput> = {}
): HandoffNotificationContentInput {
  return {
    type: 'ephemeral',
    name: 'fix-login',
    parentName: 'my-project',
    branch: 'fix-login',
    ...overrides,
  };
}

describe('buildHandoffNotificationContent', () => {
  it('uses chatroom name as title', () => {
    expect(notificationContent({ type: 'main', name: 'My Project', teamName: 'Duo' })).toEqual({
      title: 'My Project',
      body: 'Tasks complete',
    });
  });

  it('falls back to team name then Chatroom for a main room', () => {
    expect(notificationContent({ type: 'main', name: undefined, teamName: 'Duo' }).title).toBe(
      'Duo'
    );
    expect(notificationContent({ type: 'main' }).title).toBe('Chatroom');
  });

  it('titles a child with its composed displayed name', () => {
    expect(notificationContent(child())).toEqual({
      title: 'my-project · fix-login',
      body: 'Tasks complete',
    });
  });

  it('masks the branch part of the child title and keeps the parent name', () => {
    const masked = notificationContent(child({ sensitive: true }), true);
    expect(masked).toEqual({ title: `my-project · ${MASKED_BRANCH}`, body: 'Tasks complete' });
    expect(masked.title).not.toContain('fix-login');
    expect(masked.body).not.toContain('fix-login');

    expect(notificationContent(child({ sensitive: true }), false)).toEqual({
      title: 'my-project · fix-login',
      body: 'Tasks complete',
    });
  });

  it('uses the remembered branch over the live branch for a rested child', () => {
    expect(
      notificationContent(
        child({ branch: 'main', rememberedBranch: 'fix-login', defaultBranch: 'main' })
      )
    ).toEqual({ title: 'my-project · fix-login', body: 'Tasks complete' });
  });

  it('keeps the real branch for a non-sensitive child with privacy mode on and off', () => {
    for (const sensitive of [false, undefined] as const) {
      for (const privacyModeActive of [true, false]) {
        expect(
          notificationContent(child({ branch: 'feat/invoices', sensitive }), privacyModeActive)
        ).toEqual({ title: 'my-project · feat/invoices', body: 'Tasks complete' });
      }
    }
  });

  it('uses the remembered branch for a detached head and the own name without one', () => {
    expect(
      notificationContent(child({ branch: 'HEAD', rememberedBranch: 'fix-login' })).title
    ).toBe('my-project · fix-login');
    expect(notificationContent(child({ branch: 'HEAD' })).title).toBe('fix-login');
  });

  it('keeps a long remembered branch name whole in the title', () => {
    const long = 'feature/invoices-export-redesign-2026';
    const title = notificationContent(
      child({ branch: 'main', rememberedBranch: long, defaultBranch: 'main' })
    ).title;

    expect(title).toBe(`my-project · ${long}`);
    expect(title).not.toContain('…');
  });

  it('uses the own name for a missing parent or no branch part', () => {
    expect(
      notificationContent(
        child({ parentName: 'my-project', missingParent: true, rememberedBranch: 'fix-login' })
      ).title
    ).toBe('fix-login');
    expect(notificationContent(child({ parentName: 'my-project', branch: undefined })).title).toBe(
      'fix-login'
    );
    expect(notificationContent(child({ branch: '   ' })).title).toBe('fix-login');
  });

  it('falls back to Ephemeral chatroom for an unnamed child with no branch part', () => {
    expect(
      notificationContent({
        type: 'ephemeral',
        name: undefined,
        parentName: 'my-project',
        branch: undefined,
      }).title
    ).toBe('Ephemeral chatroom');
  });

  it('composes with Chatroom for a present parent whose display name falls back', () => {
    expect(notificationContent(child({ parentName: 'Chatroom' })).title).toBe(
      'Chatroom · fix-login'
    );
  });

  it('never prints a chatroom id in the title or body', () => {
    const targets: HandoffNotificationTarget[] = [
      {
        _id: CHATROOM_ID,
        type: 'main',
        name: 'My Project',
        teamName: 'Duo',
        hasUnreadHandoff: false,
      },
      {
        _id: CHATROOM_ID,
        type: 'ephemeral',
        name: 'fix-login',
        parentName: 'Billing',
        branch: 'feat/invoices',
        hasUnreadHandoff: false,
      },
      {
        _id: CHATROOM_ID,
        type: 'ephemeral',
        name: 'fix-login',
        parentName: 'Billing',
        hasUnreadHandoff: false,
      },
    ];

    for (const target of targets) {
      const content = notificationContent(target);
      expect(content.body).toBe('Tasks complete');
      expect(content.title).not.toContain(CHATROOM_ID);
      expect(content.body).not.toContain(CHATROOM_ID);
    }
  });
});
