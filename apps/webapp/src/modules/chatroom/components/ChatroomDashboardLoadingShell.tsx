import { ChatroomLoader } from '@/components/ui/chatroom-loader';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Chatroom frame shown while the chatroom queries resolve.
 *
 * A tap in the listing navigates straight into this shell, so the screen reads
 * as "chatroom opening" instead of a blank page or a full-height spinner.
 */
export function ChatroomDashboardLoadingShell() {
  return (
    <div
      data-testid="chatroom-loading-shell"
      aria-busy="true"
      className="chatroom-root flex h-full flex-col overflow-hidden bg-chatroom-bg-primary text-chatroom-text-primary font-sans"
    >
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Activity bar frame — matches the real icon rail beside it. */}
        <div
          data-testid="chatroom-loading-activity-bar"
          className="flex w-12 shrink-0 flex-col items-center gap-1 border-r-2 border-chatroom-border-strong bg-chatroom-bg-surface pt-1"
        >
          {[0, 1, 2, 3, 4].map((index) => (
            <Skeleton key={index} className="size-8" />
          ))}
        </div>

        {/* Messages pane frame — title row, message bodies, composer slot. */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex h-10 shrink-0 items-center justify-between gap-4 border-b-2 border-chatroom-border-strong px-4">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-6 w-24" />
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-12 w-3/4" />
            <div className="mt-auto flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-chatroom-text-muted">
              <ChatroomLoader size="sm" label="Opening chatroom" />
              <span>Opening chatroom…</span>
            </div>
          </div>

          <div className="shrink-0 border-t-2 border-chatroom-border-strong p-3">
            <Skeleton className="h-16 w-full" />
          </div>
        </div>
      </div>
    </div>
  );
}
