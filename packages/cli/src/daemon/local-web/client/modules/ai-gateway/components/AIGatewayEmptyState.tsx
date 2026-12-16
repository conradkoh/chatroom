import { Plus, Waypoints } from 'lucide-react';

import { Button } from '@/components/ui/button';

export function AIGatewayEmptyState({ onAdd }: { onAdd: () => void }) {
  return (
    <div
      role="status"
      className="mx-auto flex min-h-[260px] w-full max-w-lg flex-col items-center justify-center gap-3 border border-chatroom-border bg-chatroom-bg-secondary p-6 text-center sm:min-h-[280px] sm:p-8"
    >
      <Waypoints className="size-8 text-chatroom-text-muted" aria-hidden="true" />
      <h3 className="text-sm font-medium">AI Gateway is off</h3>
      <p className="max-w-sm text-xs text-chatroom-text-secondary">
        No connections yet. The AI Gateway turns on when you save your first opencode-go connection.
        Add a connection to enable chatroom-local-ai-gateway models; opencode-go models stay direct.
      </p>
      <Button type="button" size="sm" onClick={onAdd}>
        <Plus className="size-4" aria-hidden="true" />
        Add connection
      </Button>
    </div>
  );
}
