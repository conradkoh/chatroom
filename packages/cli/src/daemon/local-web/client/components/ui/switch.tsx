import { Switch as SwitchPrimitive } from '@base-ui/react/switch';

import { cn } from '@/lib/utils';

export function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        'group/switch inline-flex h-[18px] w-8 shrink-0 items-center rounded-none border border-chatroom-border bg-chatroom-bg-tertiary p-px outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 data-checked:border-chatroom-accent data-checked:bg-chatroom-accent data-disabled:cursor-not-allowed data-disabled:opacity-50',
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="block size-3.5 rounded-none bg-chatroom-text-muted transition-transform group-data-checked/switch:translate-x-[14px] group-data-checked/switch:bg-chatroom-text-on-accent"
      />
    </SwitchPrimitive.Root>
  );
}
