import { Skeleton } from '@/components/ui/skeleton';

export function AiGatewayLoadingSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading AI Gateway"
      className="flex flex-col gap-4 sm:gap-6 xl:grid xl:grid-cols-[minmax(0,1fr)_360px]"
    >
      <div className="flex min-w-0 flex-col gap-4 sm:gap-6">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-10 w-full" />
        <div className="border border-chatroom-border bg-chatroom-bg-secondary p-3 sm:p-4">
          <Skeleton className="mb-3 h-5 w-32" />
          <div className="flex flex-col gap-2">
            <Skeleton className="h-[132px] w-full sm:h-[104px]" />
            <Skeleton className="h-[132px] w-full sm:h-[104px]" />
          </div>
        </div>
        <div className="border border-chatroom-border bg-chatroom-bg-secondary p-3 sm:p-4">
          <Skeleton className="mb-3 h-5 w-40" />
          <div className="flex flex-col gap-2">
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-28 w-full" />
          </div>
        </div>
      </div>
      <Skeleton className="hidden h-72 w-full xl:block" />
    </div>
  );
}
