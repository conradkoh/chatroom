import type { ReactNode } from 'react';

export function LogsPageHeader({
  title = 'Session logs',
  actions,
}: {
  title?: string | undefined;
  actions?: ReactNode | undefined;
}) {
  return (
    <div className="flex flex-col items-stretch gap-3 xl:flex-row xl:items-center xl:justify-between xl:gap-4">
      <h2 className="shrink-0 text-lg font-medium tracking-tight">{title}</h2>
      {actions}
    </div>
  );
}
