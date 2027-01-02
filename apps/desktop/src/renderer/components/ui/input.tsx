import * as React from 'react';

import { cn } from '@/lib/utils';

export function Input({ className, ...props }: React.ComponentProps<'input'>) {
  return (
    // eslint-disable-next-line react/forbid-elements -- desktop shell owns its own input primitive
    <input
      data-slot="input"
      className={cn(
        'h-9 w-full min-w-0 rounded-none border border-chatroom-border bg-chatroom-bg-tertiary px-2.5 py-1.5 text-sm text-chatroom-text-primary outline-none transition-colors placeholder:text-chatroom-text-muted hover:border-chatroom-border-strong focus:border-chatroom-accent focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-chatroom-status-error',
        className
      )}
      {...props}
    />
  );
}
