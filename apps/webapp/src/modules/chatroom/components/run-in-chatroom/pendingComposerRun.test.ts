/**
 * pendingComposerRun — the take-once seam beside pendingComposerFocus.
 */

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  peekPendingComposerRun,
  requestComposerRunAfterNavigation,
  resetPendingComposerRunForTests,
  subscribePendingComposerRun,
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
    const run = {
      chatroomId: 'room-b' as Id<'chatroom_rooms'>,
      attachment: attachment('bl-1'),
      view: 'messages' as const,
    };
    requestComposerRunAfterNavigation(run);

    expect(peekPendingComposerRun()).toEqual(run);
    expect(takePendingComposerRun()).toEqual(run);
    expect(takePendingComposerRun()).toBeNull();
    expect(peekPendingComposerRun()).toBeNull();
  });

  it('lets a later request replace the previous payload', () => {
    requestComposerRunAfterNavigation({
      chatroomId: 'room-b' as Id<'chatroom_rooms'>,
      attachment: attachment('bl-1'),
      view: 'messages',
    });
    requestComposerRunAfterNavigation({
      chatroomId: 'room-b' as Id<'chatroom_rooms'>,
      attachment: attachment('bl-2'),
      view: 'messages',
    });

    expect(takePendingComposerRun()?.attachment.id).toBe('bl-2');
  });

  it('notifies a mounted subscriber and stops after unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = subscribePendingComposerRun(listener);

    requestComposerRunAfterNavigation({
      chatroomId: 'room-b' as Id<'chatroom_rooms'>,
      attachment: attachment('bl-1'),
      view: 'messages',
    });
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    requestComposerRunAfterNavigation({
      chatroomId: 'room-b' as Id<'chatroom_rooms'>,
      attachment: attachment('bl-2'),
      view: 'messages',
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('clears the payload for tests', () => {
    requestComposerRunAfterNavigation({
      chatroomId: 'room-b' as Id<'chatroom_rooms'>,
      attachment: attachment('bl-1'),
      view: 'messages',
    });
    resetPendingComposerRunForTests();

    expect(takePendingComposerRun()).toBeNull();
  });
});
