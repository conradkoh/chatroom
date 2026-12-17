'use client';

import { Radio as RadioPrimitive } from '@base-ui/react/radio';
import { RadioGroup as RadioGroupPrimitive } from '@base-ui/react/radio-group';

import { cn } from '@/lib/utils';
import { chatroomFocusOutlineClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

function RadioGroup({ className, ...props }: RadioGroupPrimitive.Props) {
  return (
    <RadioGroupPrimitive
      data-slot="radio-group"
      className={cn('grid w-full gap-3', className)}
      {...props}
    />
  );
}

function RadioGroupItem({ className, ...props }: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      className={cn(
        `group/radio-group-item peer relative flex aspect-square size-4 shrink-0 rounded-none border border-chatroom-border bg-chatroom-bg-secondary outline-none after:absolute after:-inset-x-3 after:-inset-y-2 ${chatroomFocusOutlineClassName} disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-chatroom-status-error aria-invalid:ring-3 aria-invalid:ring-chatroom-status-error/20 aria-invalid:aria-checked:border-chatroom-accent data-checked:border-chatroom-accent data-checked:bg-chatroom-accent data-checked:text-chatroom-bg-primary`,
        className
      )}
      {...props}
    >
      <RadioPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="flex size-4 items-center justify-center"
      >
        <span className="absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-none bg-chatroom-bg-primary" />
      </RadioPrimitive.Indicator>
    </RadioPrimitive.Root>
  );
}

export { RadioGroup, RadioGroupItem };
