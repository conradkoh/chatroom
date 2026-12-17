'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';

import { PageLoader } from '@/components/ui/chatroom-loader';
import { cn } from '@/lib/utils';
import { ChatroomDashboard } from '@/modules/chatroom';
import { ChatroomSidebar } from '@/modules/chatroom/components/ChatroomSidebar';
import { AgentPanelDataProvider } from '@/modules/chatroom/context/AgentPanelDataContext';
import { useCommandDialogActions } from '@/modules/chatroom/context/CommandDialogContext';
import { useObserveChatroom } from '@/modules/chatroom/hooks/useObserveChatroom';
import { isListingSidebarVisible } from '@/modules/chatroom/utils/focusMode';

/**
 * Client body for /app/chatroom. Kept separate from page.tsx so the route can
 * wrap useSearchParams() in Suspense (avoids blocking the full app shell on RSC).
 */
export function ChatroomPageClient() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const rawId = searchParams.get('id');
  const { closeDialog } = useCommandDialogActions();

  const handleBack = () => {
    closeDialog();
    router.push('/app');
  };

  if (!rawId) {
    return <ChatroomNotFound onGoToChatrooms={handleBack} />;
  }

  return <ChatroomRouteGate rawId={rawId} onBack={handleBack} />;
}

/**
 * Resolves the raw URL id before any typed chatroom query mounts.
 *
 * The raw string can come from another deployment. Only the string-typed gate
 * may receive it; every component below receives the resolved chatroom id.
 */
function ChatroomRouteGate({ rawId, onBack }: { rawId: string; onBack: () => void }) {
  const resolved = useSessionQuery(api.chatrooms.resolveId, { rawId });
  const resolvedChatroomId = resolved?.status === 'valid' ? resolved.chatroomId : null;
  const [lastAcceptedChatroomId, setLastAcceptedChatroomId] = useState<string | null>(null);

  // Remember each accepted id so the layout can stay mounted while the next id resolves.
  if (resolvedChatroomId !== null && resolvedChatroomId !== lastAcceptedChatroomId) {
    setLastAcceptedChatroomId(resolvedChatroomId);
  }

  if (resolved?.status === 'not-found') {
    // Drop the retained id so a later pending id starts from the spinner.
    if (lastAcceptedChatroomId !== null) {
      setLastAcceptedChatroomId(null);
    }
    return <ChatroomNotFound onGoToChatrooms={onBack} />;
  }

  const activeChatroomId = resolvedChatroomId ?? lastAcceptedChatroomId;

  if (activeChatroomId === null) {
    return <PageLoader />;
  }

  return <ChatroomRouteBody chatroomId={activeChatroomId} onBack={onBack} />;
}

/** The dashboard body. Mounts only after the route gate accepts the id. */
function ChatroomRouteBody({ chatroomId, onBack }: { chatroomId: string; onBack: () => void }) {
  useObserveChatroom(chatroomId);
  const [focusModeEnabled, setFocusModeEnabled] = useState(false);
  const listingSidebarVisible = isListingSidebarVisible(focusModeEnabled);

  return (
    <div className="flex h-full overflow-hidden">
      <div
        className={cn(
          'chatroom-root hidden lg:flex flex-shrink-0 border-r-2 border-chatroom-border-strong bg-chatroom-bg-surface transition-all duration-200 overflow-hidden',
          listingSidebarVisible ? 'w-80' : 'w-0 border-r-0'
        )}
      >
        {listingSidebarVisible && <ChatroomSidebar activeChatroomId={chatroomId} />}
      </div>

      <div className="flex-1 min-w-0">
        <AgentPanelDataProvider chatroomId={chatroomId}>
          <ChatroomDashboard
            key={chatroomId}
            chatroomId={chatroomId}
            onBack={onBack}
            focusModeEnabled={focusModeEnabled}
            onSetFocusModeEnabled={setFocusModeEnabled}
          />
        </AgentPanelDataProvider>
      </div>
    </div>
  );
}

/** Shown when the URL has no chatroom id or points at no chatroom this deployment can open. */
function ChatroomNotFound({ onGoToChatrooms }: { onGoToChatrooms: () => void }) {
  return (
    <div className="chatroom-root flex h-full flex-col items-center justify-center bg-chatroom-bg-primary px-6 text-center">
      <h1 className="text-lg font-bold uppercase tracking-widest text-chatroom-text-primary">
        Chatroom not found
      </h1>
      <p className="mt-3 max-w-md text-sm text-chatroom-text-muted">
        This link points to a chatroom that is not available on this deployment.
      </p>
      <button
        type="button"
        onClick={onGoToChatrooms}
        className="mt-6 bg-chatroom-accent px-6 py-3 text-sm font-bold uppercase tracking-widest text-chatroom-bg-primary transition-colors hover:bg-chatroom-text-secondary"
      >
        Go to chatrooms
      </button>
    </div>
  );
}
