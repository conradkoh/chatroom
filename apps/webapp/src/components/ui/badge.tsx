import { mergeProps } from '@base-ui/react/merge-props';
import { useRender } from '@base-ui/react/use-render';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-none border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-all focus-visible:border-chatroom-border-strong focus-visible:ring-[3px] focus-visible:ring-chatroom-text-muted/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-chatroom-status-error aria-invalid:ring-chatroom-status-error/20 [&>svg]:pointer-events-none [&>svg]:size-3!',
  {
    variants: {
      variant: {
        default: 'bg-chatroom-accent text-chatroom-bg-primary [a]:hover:bg-chatroom-accent/80',
        secondary:
          'bg-chatroom-bg-tertiary text-chatroom-text-primary [a]:hover:bg-chatroom-bg-hover',
        destructive:
          'bg-chatroom-status-error/10 text-chatroom-status-error focus-visible:ring-chatroom-status-error/20 [a]:hover:bg-chatroom-status-error/20',
        outline: 'border-chatroom-border text-chatroom-text-primary [a]:hover:bg-chatroom-bg-hover',
        ghost: 'hover:bg-chatroom-bg-hover hover:text-chatroom-text-muted',
        link: 'text-chatroom-accent underline-offset-4 hover:underline',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);

function Badge({
  className,
  variant = 'default',
  render,
  ...props
}: useRender.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: 'span',
    props: mergeProps<'span'>(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props
    ),
    render,
    state: {
      slot: 'badge',
      variant,
    },
  });
}

export { Badge, badgeVariants };
