/**
 * pendingComposerRun — the take-once seam beside pendingComposerFocus.
 */

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  peekPendingComposerRun,
  requestComposerRunAfterNavigation,
  resetPendingComposerRunForTests,
  takePendingComposerRun,
} from './pendingComposerRun';
import type { BacklogAttachment } from '../../attachments';

function attachment(id: string): BacklogAttachment {
  return { type: 'backlog', id: id as Id<'chatroom_backlog'>, content: `Item ${id}` };
}

describe('pendingComposerRun', () => {
  beforeEach(() => {
    resetPendingComposerRunForTests();
  });

  it('returns the payload once and then clears it', () => {
    const run = { attachment: attachment('bl-1'), view: 'messages' as const };
    requestComposerRunAfterNavigation(run);

    expect(peekPendingComposerRun()).toEqual(run);
    expect(takePendingComposerRun()).toEqual(run);
    expect(takePendingComposerRun()).toBeNull();
    expect(peekPendingComposerRun()).toBeNull();
  });

  it('lets a later request replace the previous payload', () => {
    requestComposerRunAfterNavigation({ attachment: attachment('bl-1'), view: 'messages' });
    requestComposerRunAfterNavigation({ attachment: attachment('bl-2'), view: 'messages' });

    expect(takePendingComposerRun()?.attachment.id).toBe('bl-2');
  });

  it('clears the payload for tests', () => {
    requestComposerRunAfterNavigation({ attachment: attachment('bl-1'), view: 'messages' });
    resetPendingComposerRunForTests();

    expect(takePendingComposerRun()).toBeNull();
  });
});
