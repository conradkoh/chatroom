'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { AlertTriangle, MessagesSquare, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useRef, useState, type RefObject } from 'react';

import { ErrorBoundary } from '../ErrorBoundary';
import { MOBILE_DRAWER_CONTENT_CLASSNAME, MOBILE_DRAWER_POPUP_CLASSNAME } from '../picker';
import { EphemeralChildList } from './EphemeralChildList';
import { EphemeralCleanupRecovery } from './EphemeralCleanupRecovery';
import { EPHEMERAL_LISTING } from './ephemeralCopy';
import { splitEphemeralListing } from './ephemeralRowState';

import { Drawer, DrawerClose, DrawerContent, DrawerTitle } from '@/components/ui/drawer';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

const LOADING_ROW_COUNT = 3;

export interface EphemeralChatroomsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  parentChatroomId: Id<'chatroom_rooms'>;
  parentName: string;
}

function SheetLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      data-testid="ephemeral-sheet-error"
      role="alert"
      className="m-4 border border-chatroom-status-error/40 bg-chatroom-status-error/10 p-4"
    >
      <p className="flex items-start gap-2 text-sm font-bold text-chatroom-status-error">
        <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
        {EPHEMERAL_LISTING.error}
      </p>
      <p className="mt-1 pl-6 text-[11px] leading-snug text-chatroom-text-muted">
        {EPHEMERAL_LISTING.errorHint}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="ml-6 mt-3 inline-flex h-9 items-center justify-center bg-chatroom-accent px-4 text-[11px] font-bold uppercase tracking-wide text-chatroom-bg-primary hover:bg-chatroom-text-secondary"
      >
        {EPHEMERAL_LISTING.retry}
      </button>
    </div>
  );
}

interface SheetBodyProps {
  parentChatroomId: Id<'chatroom_rooms'>;
  onOpenChild: (childChatroomId: Id<'chatroom_rooms'>) => void;
  /** The sheet's Close button, so a confirmed archive returns focus to it. */
  finalFocus: RefObject<HTMLElement | null>;
}

function SheetBody({ parentChatroomId, onOpenChild, finalFocus }: SheetBodyProps) {
  const children = useSessionQuery(api.chatrooms.listEphemeralChildren, { parentChatroomId });

  if (children === undefined) {
    return (
      <ul
        data-testid="ephemeral-sheet-loading"
        aria-busy="true"
        aria-label={EPHEMERAL_LISTING.loading}
        className="flex flex-col"
      >
        {Array.from({ length: LOADING_ROW_COUNT }).map((_, index) => (
          <li key={index} className="border-b border-chatroom-border px-4 py-3">
            <Skeleton className="h-8 w-full rounded-none" />
          </li>
        ))}
      </ul>
    );
  }

  const { rows, cleanupRecovery } = splitEphemeralListing(children);

  if (children.length === 0 || (rows.length === 0 && cleanupRecovery.length === 0)) {
    return (
      <div
        data-testid="ephemeral-sheet-empty"
        className="m-4 flex flex-col items-center gap-2 border-2 border-dashed border-chatroom-border p-6 text-center"
      >
        <MessagesSquare size={28} className="text-chatroom-text-muted" aria-hidden />
        <p className="text-sm font-bold text-chatroom-text-primary">{EPHEMERAL_LISTING.empty}</p>
        <p className="max-w-[18rem] text-[11px] leading-snug text-chatroom-text-muted">
          {EPHEMERAL_LISTING.emptyHint}
        </p>
      </div>
    );
  }

  return (
    <div data-testid="ephemeral-sheet-rows" className="flex flex-col">
      <EphemeralChildList
        children={children}
        density="panel"
        onOpen={onOpenChild}
        finalFocus={finalFocus}
      />
      <EphemeralCleanupRecovery
        items={cleanupRecovery}
        density="panel"
        fallbackFocus={finalFocus}
      />
    </div>
  );
}

/**
 * The mobile ephemeral listing.
 *
 * The hidden listing sidebar still mounts its own rows below 1024px, so this
 * sheet owns an independent subscription and an independent error boundary. The
 * row component owns every phase rule; the sheet only supplies the shell.
 */
export function EphemeralChatroomsSheet({
  open,
  onOpenChange,
  parentChatroomId,
  parentName,
}: EphemeralChatroomsSheetProps) {
  const router = useRouter();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [retryToken, setRetryToken] = useState(0);

  const handleRetry = useCallback(() => setRetryToken((token) => token + 1), []);
  const handleOpenChild = useCallback(
    (childChatroomId: Id<'chatroom_rooms'>) => {
      onOpenChange(false);
      router.push(`/app/chatroom?id=${childChatroomId}`);
    },
    [onOpenChange, router]
  );

  return (
    <Drawer open={open} onOpenChange={onOpenChange} showSwipeHandle repositionInputs={false}>
      <DrawerContent
        data-testid="ephemeral-sheet"
        popupClassName={MOBILE_DRAWER_POPUP_CLASSNAME}
        className={cn(
          MOBILE_DRAWER_CONTENT_CLASSNAME,
          'pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]'
        )}
        // The popup owns the height. A `max-h-*` class loses to the drawer's
        // `data-[swipe-axis=y]` max-height variant, so the cap must be inline.
        style={{ maxHeight: '80dvh' }}
      >
        <div className="flex min-h-14 shrink-0 items-start justify-between gap-3 border-b border-chatroom-border px-4 pb-2 pt-1">
          <div className="min-w-0">
            <DrawerTitle className="text-sm font-bold uppercase tracking-widest text-chatroom-text-primary">
              {EPHEMERAL_LISTING.title}
            </DrawerTitle>
            <p
              data-testid="ephemeral-sheet-parent"
              className="mt-0.5 truncate text-[11px] text-chatroom-text-muted"
            >
              {parentName}
            </p>
          </div>
          <DrawerClose
            ref={closeButtonRef}
            aria-label={EPHEMERAL_LISTING.close}
            className="-mr-1 flex h-11 w-11 shrink-0 items-center justify-center text-chatroom-text-muted transition-colors hover:text-chatroom-text-primary"
          >
            <X size={18} />
          </DrawerClose>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]">
          <ErrorBoundary
            resetKey={String(retryToken)}
            fallback={<SheetLoadError onRetry={handleRetry} />}
          >
            <SheetBody
              // The reset key alone would re-render the same query hook instance.
              // The key remounts the subscription so the retry issues a new read.
              key={retryToken}
              parentChatroomId={parentChatroomId}
              onOpenChild={handleOpenChild}
              finalFocus={closeButtonRef}
            />
          </ErrorBoundary>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
