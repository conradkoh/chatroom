import { Plus } from 'lucide-react';

import type { ConnectionView } from '../schemas';

import { PickerOptionRow } from '@/components/picker/PickerOptionRow';
import { PickerScrollBody } from '@/components/picker/PickerScrollBody';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

type Props = {
  model: string;
  available: ConnectionView[];
  disabled: boolean;
  onAdd: (connectionId: string) => void;
};

export function PrecedenceAddConnectionPopover({ model, available, disabled, onAdd }: Props) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            aria-label={`Add connection to ${model}`}
          >
            <Plus className="size-4" aria-hidden="true" />
            Add connection
          </Button>
        }
      />
      <PopoverContent align="end" sideOffset={4} className="w-64 max-w-[calc(100vw-2rem)]">
        <PickerScrollBody maxHeightClassName="max-h-60">
          {available.map((connection) => (
            <PickerOptionRow key={connection.id} onSelect={() => onAdd(connection.id)}>
              <span className="block truncate">{connection.label}</span>
              <span className="flex items-center gap-2 font-mono text-xs text-chatroom-text-muted">
                {connection.maskedKey}
                {!connection.enabled ? <span>Disabled</span> : null}
              </span>
            </PickerOptionRow>
          ))}
        </PickerScrollBody>
      </PopoverContent>
    </Popover>
  );
}
