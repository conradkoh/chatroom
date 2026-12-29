import { describe, expect, it } from 'vitest';

import { buildHandoffNotificationContent } from './handoffNotificationContent';
import { MASKED_BRANCH } from '../components/ephemeral/ephemeralRowState';
import type { HandoffNotificationTarget } from '../context/ChatroomListingContext';

const CHATROOM_ID = 'jd7abc1234567890abcdefghijklmn';

describe('buildHandoffNotificationContent', () => {
  it('uses chatroom name as title', () => {
    expect(buildHandoffNotificationContent({ name: 'My Project', teamName: 'Duo' })).toEqual({
      title: 'My Project',
      body: 'Tasks complete',
    });
  });

  it('falls back to team name then Chatroom', () => {
    expect(buildHandoffNotificationContent({ name: undefined, teamName: 'Duo' }).title).toBe('Duo');
    expect(buildHandoffNotificationContent({}).title).toBe('Chatroom');
  });

  it('titles an ephemeral child with its parent name and branch', () => {
    expect(
      buildHandoffNotificationContent({
        name: 'fix-login',
        parentName: 'Billing',
        branch: 'feat/invoices',
      })
    ).toEqual({ title: 'Billing · feat/invoices', body: 'Tasks complete' });
  });

  it('masks the branch when the child is sensitive', () => {
    const content = buildHandoffNotificationContent({
      parentName: 'Billing',
      branch: 'feat/invoices',
      sensitive: true,
    });
    expect(content).toEqual({ title: `Billing · ${MASKED_BRANCH}`, body: 'Tasks complete' });
    expect(content.title).not.toContain('feat/invoices');
    expect(content.body).not.toContain('feat/invoices');
  });

  it('keeps the real branch when sensitive is false or absent', () => {
    expect(
      buildHandoffNotificationContent({
        name: 'fix-login',
        parentName: 'Billing',
        branch: 'feat/invoices',
        sensitive: false,
      })
    ).toEqual({ title: 'Billing · feat/invoices', body: 'Tasks complete' });
    expect(
      buildHandoffNotificationContent({
        name: 'fix-login',
        parentName: 'Billing',
        branch: 'feat/invoices',
      })
    ).toEqual({ title: 'Billing · feat/invoices', body: 'Tasks complete' });
  });

  it('falls back to Chatroom for an unnamed parent', () => {
    expect(
      buildHandoffNotificationContent({ name: 'fix-login', branch: 'feat/invoices' }).title
    ).toBe('Chatroom · feat/invoices');
    expect(
      buildHandoffNotificationContent({
        name: 'fix-login',
        parentName: '   ',
        branch: 'feat/invoices',
      }).title
    ).toBe('Chatroom · feat/invoices');
  });

  it('maps a detached head branch to detached HEAD', () => {
    expect(
      buildHandoffNotificationContent({
        name: 'fix-login',
        parentName: 'Billing',
        branch: 'HEAD',
      })
    ).toEqual({ title: 'Billing · detached HEAD', body: 'Tasks complete' });
  });

  it('falls back to the child name when the branch is unknown or the parent is missing', () => {
    expect(
      buildHandoffNotificationContent({ name: 'fix-login', parentName: 'Billing' }).title
    ).toBe('fix-login');
    expect(
      buildHandoffNotificationContent({
        name: 'fix-login',
        parentName: 'Billing',
        branch: '   ',
      }).title
    ).toBe('fix-login');
    expect(
      buildHandoffNotificationContent({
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
      const content = buildHandoffNotificationContent(target);
      expect(content.body).toBe('Tasks complete');
      expect(content.title).not.toContain(CHATROOM_ID);
      expect(content.body).not.toContain(CHATROOM_ID);
    }
  });
});
