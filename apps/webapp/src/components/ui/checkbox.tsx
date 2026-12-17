'use client';

import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox';
import { CheckIcon } from 'lucide-react';

import { cn } from '@/lib/utils';
import { chatroomFocusOutlineClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        `peer relative flex size-4 shrink-0 items-center justify-center rounded-none border border-chatroom-border bg-chatroom-bg-secondary shadow-xs transition-shadow outline-none group-has-disabled/field:opacity-50 after:absolute after:-inset-x-3 after:-inset-y-2 ${chatroomFocusOutlineClassName} disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-chatroom-status-error aria-invalid:ring-3 aria-invalid:ring-chatroom-status-error/20 aria-invalid:aria-checked:border-chatroom-accent data-checked:border-chatroom-accent data-checked:bg-chatroom-accent data-checked:text-chatroom-bg-primary`,
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none [&>svg]:size-3.5"
      >
        <CheckIcon />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
