'use client';

import { Check, MessageSquare, Server } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect } from 'react';

import { AppSectionTabs } from './AppSectionTabs';
import { ChatroomBrowser } from './chatroom-selector/ChatroomBrowser';
import { CopyButton } from './CopyButton';
import type { ChatroomWithStatus } from '../context/ChatroomListingContext';
import { NewChatroomWizard } from '../features/new-chatroom/NewChatroomWizard';
import { useChatroomListingStatuses } from '../hooks/useChatroomListingStatuses';

import { ChatroomLoader } from '@/components/ui/chatroom-loader';
import type { ChatroomStatus } from '@/domain/entities/chatroom-status';
import { useConnectedMachines } from '@/hooks/useConnectedMachines';
import { getDaemonStartCommand } from '@/lib/environment';

interface ChatroomSelectorProps {
  onSelect: (chatroomId: string) => void;
}

function ChatroomLoadingState() {
  return (
    <div className="chatroom-root min-h-screen bg-chatroom-bg-primary text-chatroom-text-primary p-6">
      <div className="flex flex-col items-center justify-center gap-4 py-12">
        <ChatroomLoader size="md" />
        <span className="text-chatroom-text-muted text-sm">Loading chatrooms...</span>
      </div>
    </div>
  );
}

type FirstLoginStep1State = 'loading' | 'no-machine' | 'registered-offline' | 'done';

/** Shown when the user has no chatrooms yet. */
function ChatroomEmptyState({ onCreate }: { onCreate: () => void }) {
  const { machines, connectedMachineIds, isLoading: machinesLoading } = useConnectedMachines();
  const step1State: FirstLoginStep1State = machinesLoading
    ? 'loading'
    : connectedMachineIds.size > 0
      ? 'done'
      : machines.length > 0
        ? 'registered-offline'
        : 'no-machine';
  const daemonStartCommand = getDaemonStartCommand();
  const step2Enabled = step1State === 'done';

  return (
    <div className="chatroom-root min-h-screen bg-chatroom-bg-primary text-chatroom-text-primary p-6">
      <AppSectionTabs />
      <div className="mb-6 border-b-2 border-chatroom-border pb-6">
        <h1 className="text-lg font-bold uppercase tracking-widest mb-2">Welcome</h1>
        <p className="text-chatroom-text-muted text-sm">
          Set up a machine, then create your first chatroom
        </p>
      </div>

      <div
        data-testid="first-login-onboarding"
        className="mx-auto w-full max-w-xl border-2 border-chatroom-border bg-chatroom-bg-surface p-4 sm:p-6"
      >
        <section data-testid="first-login-step1" aria-label="Step 1 of 2: Set up a machine">
          <p className="text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted">
            Step 1 of 2
          </p>
          <div className="mt-2 flex items-center gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center border-2 border-chatroom-border text-chatroom-text-primary">
              {step1State === 'loading' ? (
                <ChatroomLoader size="md" label="Checking your machines" />
              ) : step1State === 'done' ? (
                <Check size={20} className="text-chatroom-status-success" />
              ) : (
                <Server size={20} className="text-chatroom-text-muted" />
              )}
            </span>
            <h2 className="text-sm font-bold uppercase tracking-widest text-chatroom-text-primary">
              Set up a machine
            </h2>
          </div>

          {step1State === 'loading' && (
            <p className="mt-2 text-xs text-chatroom-text-muted">Checking your machines...</p>
          )}
          {step1State === 'no-machine' && (
            <p className="mt-2 text-xs text-chatroom-text-muted">
              No machine is connected yet. Start the chatroom daemon on a machine, then this page
              updates on its own.
            </p>
          )}
          {step1State === 'registered-offline' && (
            <p className="mt-2 text-xs text-chatroom-text-muted">
              A machine is registered but not connected. Start the chatroom daemon on that machine,
              then this page updates on its own.
            </p>
          )}
          {step1State === 'done' && (
            <p className="mt-2 text-xs text-chatroom-text-muted">A machine is connected.</p>
          )}

          {(step1State === 'no-machine' || step1State === 'registered-offline') && (
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <code
                data-testid="first-login-step1-command"
                className="break-all border border-chatroom-border bg-chatroom-bg-tertiary px-2 py-1.5 font-mono text-xs text-chatroom-status-success sm:min-w-0 sm:flex-1"
              >
                {daemonStartCommand}
              </code>
              <CopyButton
                text={daemonStartCommand}
                label="Copy"
                copiedLabel="Copied!"
                className="shrink-0 self-start sm:self-center"
              />
            </div>
          )}
        </section>

        <section
          data-testid="first-login-step2"
          aria-label="Step 2 of 2: Create your first chatroom"
          className="mt-6 border-t border-chatroom-border pt-6"
        >
          <p className="text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted">
            Step 2 of 2
          </p>
          <div className="mt-2 flex items-center gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center border-2 border-chatroom-border text-sm font-bold text-chatroom-text-primary">
              2
            </span>
            <h2 className="text-sm font-bold uppercase tracking-widest text-chatroom-text-primary">
              Create your first chatroom
            </h2>
            <MessageSquare size={20} className="text-chatroom-text-muted" />
          </div>

          {!step2Enabled && (
            <p id="first-login-step2-reason" className="mt-2 text-xs text-chatroom-text-muted">
              {step1State === 'loading'
                ? 'Available once your machines finish loading.'
                : 'Connect a machine in Step 1 first.'}
            </p>
          )}

          {step2Enabled ? (
            <button
              type="button"
              data-testid="first-login-step2-create"
              onClick={onCreate}
              className="mt-3 bg-chatroom-accent px-6 py-3 text-sm font-bold uppercase tracking-widest text-chatroom-bg-primary cursor-pointer transition-all duration-100 hover:bg-chatroom-text-secondary"
            >
              Create New Chatroom
            </button>
          ) : (
            <button
              type="button"
              disabled
              data-testid="first-login-step2-create"
              aria-describedby="first-login-step2-reason"
              className="mt-3 cursor-not-allowed border border-chatroom-border bg-chatroom-bg-tertiary px-6 py-3 text-sm font-bold uppercase tracking-widest text-chatroom-text-muted opacity-60"
            >
              Create New Chatroom
            </button>
          )}
        </section>
      </div>
    </div>
  );
}

function ChatroomListOrEmpty({
  chatrooms,
  statuses,
  activeEphemeralParentIds,
  onSelect,
  onCreate,
}: {
  chatrooms: ChatroomWithStatus[] | undefined;
  statuses: ReadonlyMap<string, ChatroomStatus>;
  activeEphemeralParentIds: ReadonlySet<string>;
  onSelect: (chatroomId: string) => void;
  onCreate: () => void;
}) {
  if (!chatrooms || chatrooms.length === 0) {
    return <ChatroomEmptyState onCreate={onCreate} />;
  }
  return (
    <ChatroomBrowser
      chatrooms={chatrooms}
      statuses={statuses}
      activeEphemeralParentIds={activeEphemeralParentIds}
      onSelect={onSelect}
      onCreate={onCreate}
    />
  );
}

export function ChatroomSelector({ onSelect }: ChatroomSelectorProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const showCreateForm = searchParams.get('create') === 'true';
  const { chatrooms, statuses, isLoading, activeEphemeralParentIds } = useChatroomListingStatuses();

  // Warm the chatroom route while the user reads the listing. The first tap then
  // renders the chatroom shell instead of waiting for the route chunk.
  useEffect(() => {
    router.prefetch('/app/chatroom');
  }, [router]);

  const handleOpenCreateForm = useCallback(() => {
    router.push('/app?create=true');
  }, [router]);

  const handleCancelCreateForm = useCallback(() => {
    router.back();
  }, [router]);

  if (isLoading) {
    return <ChatroomLoadingState />;
  }

  if (showCreateForm) {
    return (
      <div className="chatroom-root flex min-h-0 flex-1 justify-center bg-chatroom-bg-primary text-chatroom-text-primary sm:items-start sm:p-6 sm:pt-12">
        <NewChatroomWizard onCreated={onSelect} onCancel={handleCancelCreateForm} />
      </div>
    );
  }

  return (
    <ChatroomListOrEmpty
      chatrooms={chatrooms}
      statuses={statuses}
      activeEphemeralParentIds={activeEphemeralParentIds}
      onSelect={onSelect}
      onCreate={handleOpenCreateForm}
    />
  );
}
