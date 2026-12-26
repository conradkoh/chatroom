'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { ConversationMessageList } from './ConversationMessageList';
import { useConversation } from './hooks/useConversation';
import { PageNavigator } from './PageNavigator';
import { QueuedMessagesIndicator } from '../../components/QueuedMessagesIndicator';
import { ComposerPreflightBar } from '../../components/timeline/ComposerPreflightBar';
import { useChatroomListing } from '../../context/ChatroomListingContext';
import { useHandoffNotification } from '../../hooks/useHandoffNotification';

import { ChatroomLoader } from '@/components/ui/chatroom-loader';

export type ConversationNavigationActions = {
  goToLatestPage: () => void;
  /** Move to the latest page and pin the feed to its bottom after a user send. */
  goToLatestPageAfterSend: () => void;
};

export function ConversationPanel({
  chatroomId,
  onRegisterConversationNavigation,
  onRequestComposerFocus,
}: {
  chatroomId: string;
  onRegisterConversationNavigation?: (actions: ConversationNavigationActions) => void;
  onRequestComposerFocus?: () => void;
}) {
  const {
    events,
    messages,
    isLoading,
    isLoadingMore,
    canLoadMore,
    loadMore,
    hasPrevPage,
    hasNextPage,
    goToPrevPage,
    goToNextPage,
    pageId,
    pageKind,
    goToLatestPage,
    isOnLatestPage,
  } = useConversation(chatroomId);

  const [sendScrollPending, setSendScrollPending] = useState(false);

  const goToLatestPageAfterSend = useCallback(() => {
    goToLatestPage();
    setSendScrollPending(true);
  }, [goToLatestPage]);

  const handlePinToBottomApplied = useCallback(() => setSendScrollPending(false), []);

  useEffect(() => {
    onRegisterConversationNavigation?.({ goToLatestPage, goToLatestPageAfterSend });
  }, [onRegisterConversationNavigation, goToLatestPage, goToLatestPageAfterSend]);

  const { handoffNotificationTargets } = useChatroomListing();
  const notifyChatroom = useMemo(
    () => handoffNotificationTargets?.find((target) => target._id === chatroomId),
    [handoffNotificationTargets, chatroomId]
  );

  useHandoffNotification(messages, chatroomId, notifyChatroom);

  return (
    <div className="flex-1 flex flex-col min-h-0 h-full overflow-hidden">
      <PageNavigator
        hasPrevPage={hasPrevPage}
        hasNextPage={hasNextPage}
        isOnLatestPage={isOnLatestPage}
        pageKind={pageKind}
        isLoading={isLoading}
        onPrev={goToPrevPage}
        onNext={goToNextPage}
        onJumpToLatest={goToLatestPage}
      />

      {isLoading ? (
        <div className="flex-1 flex items-center justify-center min-h-0">
          <ChatroomLoader />
        </div>
      ) : (
        <ConversationMessageList
          events={events}
          pageId={pageId}
          chatroomId={chatroomId}
          canLoadMore={canLoadMore}
          isLoadingMore={isLoadingMore}
          onLoadMore={loadMore}
          pinToBottomPending={sendScrollPending && isOnLatestPage}
          onPinToBottomApplied={handlePinToBottomApplied}
        />
      )}

      <ComposerPreflightBar
        chatroomId={chatroomId as never}
        onRequestComposerFocus={onRequestComposerFocus}
      />

      <QueuedMessagesIndicator chatroomId={chatroomId as never} />
    </div>
  );
}
