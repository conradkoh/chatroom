import { Copy, Loader2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export type ApplyPrecedencePlan = {
  sourceBaseModel: string;
  sourceModel: string;
  sourceConnectionIds: string[];
  targetBaseModels: string[];
  targetModels: string[];
  overwrittenCount: number;
  newlyConfiguredCount: number;
  unchangedCount: number;
  changedCount: number;
};

export function formatModelCount(count: number): string {
  return `${count} ${count === 1 ? 'model' : 'models'}`;
}

export function formatOverwrittenCount(count: number): string {
  return `${count} already configured ${count === 1 ? 'model' : 'models'} will be overwritten.`;
}

export function formatNewCount(count: number): string {
  return `${count} unconfigured ${count === 1 ? 'model' : 'models'} will be configured.`;
}

export function formatSkippedCount(count: number): string {
  return `${count} ${count === 1 ? 'model already matches' : 'models already match'} and will be skipped.`;
}

type Props = {
  open: boolean;
  plan: ApplyPrecedencePlan | null;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (plan: ApplyPrecedencePlan) => void;
};

type BodyProps = {
  plan: ApplyPrecedencePlan;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (plan: ApplyPrecedencePlan) => void;
};

export function ApplyPrecedenceDialogBody({ plan, pending, onCancel, onConfirm }: BodyProps) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Apply precedence to all models?</DialogTitle>
        <DialogDescription>
          Copy the saved connection order from{' '}
          <span className="break-all font-mono text-chatroom-text-primary">{plan.sourceModel}</span>
          . The source model stays unchanged. This includes models hidden by the filter and copies
          disabled connections unchanged. This cannot be undone.
        </DialogDescription>
      </DialogHeader>
      <div className="mt-4 flex flex-col gap-2 border border-chatroom-border bg-chatroom-bg-secondary p-3 text-xs">
        <p className="font-medium text-chatroom-text-primary">
          {formatModelCount(plan.changedCount)} will change.
        </p>
        <ul className="flex list-disc flex-col gap-1 pl-4 text-chatroom-text-secondary">
          <li>{formatOverwrittenCount(plan.overwrittenCount)}</li>
          <li>{formatNewCount(plan.newlyConfiguredCount)}</li>
          {plan.unchangedCount > 0 ? (
            <li className="text-chatroom-text-muted">{formatSkippedCount(plan.unchangedCount)}</li>
          ) : null}
        </ul>
      </div>
      <DialogFooter className="mt-4">
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={onCancel}
          className="w-full sm:w-auto"
          autoFocus
        >
          Cancel
        </Button>
        <Button
          type="button"
          disabled={pending}
          onClick={() => onConfirm(plan)}
          className="w-full sm:w-auto"
          aria-label={
            pending
              ? 'Applying precedence to all models'
              : `Apply precedence to ${formatModelCount(plan.changedCount)}`
          }
        >
          {pending ? (
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <Copy className="size-4" aria-hidden="true" />
          )}
          {pending ? 'Applying…' : `Apply to ${formatModelCount(plan.changedCount)}`}
        </Button>
      </DialogFooter>
    </>
  );
}

export function ApplyPrecedenceDialog({ open, plan, pending, onCancel, onConfirm }: Props) {
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !pending) onCancel();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent showCloseButton={!pending}>
        {plan ? (
          <ApplyPrecedenceDialogBody
            plan={plan}
            pending={pending}
            onCancel={onCancel}
            onConfirm={onConfirm}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
