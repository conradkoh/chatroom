import { Plus, Waypoints } from 'lucide-react';

import { Button } from '@/components/ui/button';

export function AiGatewayEmptyState({ onAdd }: { onAdd: () => void }) {
  return (
    <div
      role="status"
      className="mx-auto flex min-h-[260px] w-full max-w-lg flex-col items-center justify-center gap-3 border border-chatroom-border bg-chatroom-bg-secondary p-6 text-center sm:min-h-[280px] sm:p-8"
    >
      <Waypoints className="size-8 text-chatroom-text-muted" aria-hidden="true" />
      <h3 className="text-sm font-medium">No connections yet</h3>
      <p className="max-w-sm text-xs text-chatroom-text-secondary">
        Add an opencode-go connection to route chatroom-local-ai-gateway models through the AI
        Gateway. Gateway models fail until you add a connection. opencode-go models stay direct.
      </p>
      <Button type="button" size="sm" onClick={onAdd}>
        <Plus className="size-4" aria-hidden="true" />
        Add connection
      </Button>
    </div>
  );
}
