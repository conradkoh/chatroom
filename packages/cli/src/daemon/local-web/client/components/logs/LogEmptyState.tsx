import { ScrollText } from 'lucide-react';

import { Button } from '@/components/ui/button';

type Props = {
  hasChatroom: boolean;
  role?: string | undefined;
  harness?: string | undefined;
  onClearRole?: (() => void) | undefined;
  onClearHarness?: (() => void) | undefined;
};
export function LogEmptyState({ hasChatroom, role, harness, onClearRole, onClearHarness }: Props) {
  const filtered = Boolean(role || harness);
  return (
    <div
      className="flex min-h-[400px] flex-1 flex-col items-center justify-center gap-2 border border-chatroom-border bg-chatroom-bg-secondary p-6 text-center"
      role="status"
    >
      <ScrollText className="size-8 text-chatroom-text-muted" aria-hidden="true" />
      <p className="text-sm text-chatroom-text-secondary">
        {hasChatroom ? 'No logs in this time range' : 'Select a chatroom to view logs'}
      </p>
      {hasChatroom && !filtered && (
        <p className="text-xs text-chatroom-text-muted">
          Start an agent session to see output here
        </p>
      )}
      {hasChatroom && filtered && (
        <>
          <p className="text-xs text-chatroom-text-muted">
            {role && (
              <>
                Role <span className="text-chatroom-text-primary">{role}</span>
              </>
            )}
            {role && harness && ' · '}
            {harness && (
              <>
                Harness <span className="text-chatroom-text-primary">{harness}</span>
              </>
            )}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {role && onClearRole && (
              <Button type="button" variant="outline" size="sm" onClick={onClearRole}>
                Clear role filter
              </Button>
            )}
            {harness && onClearHarness && (
              <Button type="button" variant="outline" size="sm" onClick={onClearHarness}>
                Clear harness filter
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
