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

describe('buildHandoffNotificationContent', () => {
  it('uses chatroom name as title', () => {
    expect(notificationContent({ name: 'My Project', teamName: 'Duo' })).toEqual({
      title: 'My Project',
      body: 'Tasks complete',
    });
  });

  it('falls back to team name then Chatroom', () => {
    expect(notificationContent({ name: undefined, teamName: 'Duo' }).title).toBe('Duo');
    expect(notificationContent({}).title).toBe('Chatroom');
  });

  it('titles an ephemeral child with its parent name and branch', () => {
    expect(
      notificationContent({
        name: 'fix-login',
        parentName: 'Billing',
        branch: 'feat/invoices',
      })
    ).toEqual({ title: 'Billing · feat/invoices', body: 'Tasks complete' });
  });

  it('masks a sensitive child branch only while privacy mode is on', () => {
    const sensitive = {
      parentName: 'Billing',
      branch: 'feat/invoices',
      sensitive: true,
    };
    const masked = notificationContent(sensitive, true);
    expect(masked).toEqual({ title: `Billing · ${MASKED_BRANCH}`, body: 'Tasks complete' });
    expect(masked.title).not.toContain('feat/invoices');
    expect(masked.body).not.toContain('feat/invoices');

    const unmasked = notificationContent(sensitive, false);
    expect(unmasked).toEqual({ title: 'Billing · feat/invoices', body: 'Tasks complete' });
  });

  it('keeps the real branch for a non-sensitive child with privacy mode on and off', () => {
    for (const sensitive of [false, undefined] as const) {
      for (const privacyModeActive of [true, false]) {
        expect(
          notificationContent(
            {
              name: 'fix-login',
              parentName: 'Billing',
              branch: 'feat/invoices',
              sensitive,
            },
            privacyModeActive
          )
        ).toEqual({ title: 'Billing · feat/invoices', body: 'Tasks complete' });
      }
    }
  });

  it('titles a child with a resting branch and a remembered branch', () => {
    expect(
      notificationContent({
        name: 'fix-login',
        parentName: 'Billing',
        branch: 'main',
        rememberedBranch: 'feat/invoices',
        defaultBranch: 'main',
      })
    ).toEqual({ title: 'Billing · main (previously: feat/invoices)', body: 'Tasks complete' });
  });

  it('masks the whole resting label when privacy mode is on', () => {
    const masked = notificationContent(
      {
        name: 'fix-login',
        parentName: 'Billing',
        branch: 'main',
        rememberedBranch: 'feat/invoices',
        defaultBranch: 'main',
        sensitive: true,
      },
      true
    );
    expect(masked).toEqual({ title: `Billing · ${MASKED_BRANCH}`, body: 'Tasks complete' });
    expect(masked.title).not.toContain('(previously');
    expect(masked.title).not.toContain('feat/invoices');
    expect(masked.title).not.toContain('main');

    const unmasked = notificationContent(
      {
        name: 'fix-login',
        parentName: 'Billing',
        branch: 'main',
        rememberedBranch: 'feat/invoices',
        defaultBranch: 'main',
        sensitive: true,
      },
      false
    );
    expect(unmasked.title).toBe('Billing · main (previously: feat/invoices)');
  });

  it('keeps a long remembered branch name whole in the title', () => {
    const long = 'feature/invoices-export-redesign-2026';
    const title = notificationContent({
      name: 'fix-login',
      parentName: 'Billing',
      branch: 'main',
      rememberedBranch: long,
      defaultBranch: 'main',
    }).title;

    expect(title).toBe(`Billing · main (previously: ${long})`);
    expect(title).not.toContain('…');
  });

  it('falls back to Chatroom for an unnamed parent', () => {
    expect(notificationContent({ name: 'fix-login', branch: 'feat/invoices' }).title).toBe(
      'Chatroom · feat/invoices'
    );
    expect(
      notificationContent({
        name: 'fix-login',
        parentName: '   ',
        branch: 'feat/invoices',
      }).title
    ).toBe('Chatroom · feat/invoices');
  });

  it('maps a detached head branch to detached HEAD', () => {
    expect(
      notificationContent({
        name: 'fix-login',
        parentName: 'Billing',
        branch: 'HEAD',
      })
    ).toEqual({ title: 'Billing · detached HEAD', body: 'Tasks complete' });
  });

  it('masks a sensitive detached head while privacy mode is on and shows detached HEAD when it is off', () => {
    expect(
      notificationContent(
        {
          name: 'fix-login',
          parentName: 'Billing',
          branch: 'HEAD',
          sensitive: true,
        },
        true
      ).title
    ).toBe(`Billing · ${MASKED_BRANCH}`);
    expect(
      notificationContent(
        {
          name: 'fix-login',
          parentName: 'Billing',
          branch: 'HEAD',
          sensitive: true,
        },
        false
      ).title
    ).toBe('Billing · detached HEAD');
  });

  it('falls back to the child name when the branch is unknown or the parent is missing', () => {
    expect(notificationContent({ name: 'fix-login', parentName: 'Billing' }).title).toBe(
      'fix-login'
    );
    expect(
      notificationContent({
        name: 'fix-login',
        parentName: 'Billing',
        branch: '   ',
      }).title
    ).toBe('fix-login');
    expect(
      notificationContent({
        name: 'fix-login',
        parentName: 'Billing',
        branch: 'feat/invoices',
        missingParent: true,
      }).title
    ).toBe('fix-login');
  });

  it('never prints a chatroom id in the title or body', () => {
    const targets: HandoffNotificationTarget[] = [
      { _id: CHATROOM_ID, name: 'My Project', teamName: 'Duo', hasUnreadHandoff: false },
      {
        _id: CHATROOM_ID,
        name: 'fix-login',
        parentName: 'Billing',
        branch: 'feat/invoices',
        hasUnreadHandoff: false,
      },
      { _id: CHATROOM_ID, name: 'fix-login', parentName: 'Billing', hasUnreadHandoff: false },
    ];

    for (const target of targets) {
      const content = notificationContent(target);
      expect(content.body).toBe('Tasks complete');
      expect(content.title).not.toContain(CHATROOM_ID);
      expect(content.body).not.toContain(CHATROOM_ID);
    }
  });
});
