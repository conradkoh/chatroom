import { Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { AIGatewayEmptyState } from './components/AIGatewayEmptyState';
import { AIGatewayErrorState } from './components/AIGatewayErrorState';
import { AIGatewayLoadingSkeleton } from './components/AIGatewayLoadingSkeleton';
import { ConnectionForm } from './components/ConnectionForm';
import { ConnectionsPanel } from './components/ConnectionsPanel';
import { DeleteConnectionDialog } from './components/DeleteConnectionDialog';
import { FailoverEventsList } from './components/FailoverEventsList';
import { GatewayStatusBanner } from './components/GatewayStatusBanner';
import { KeyRotationsPanel } from './components/KeyRotationsPanel';
import { ModelPrecedencePanel } from './components/ModelPrecedencePanel';
import { RecentTrafficList } from './components/RecentTrafficList';
import { TrafficSummary } from './components/TrafficSummary';
import { useAIGatewayModels } from './hooks/use-ai-gateway-models';
import { useAIGatewayMutations } from './hooks/use-ai-gateway-mutations';
import { useAIGatewaySnapshot } from './hooks/use-ai-gateway-snapshot';
import { useKeyRotationAnnouncement } from './hooks/use-key-rotation-announcement';
import { useTrafficAnnouncement } from './hooks/use-traffic-announcement';
import type { ConnectionView } from './schemas';

import { Button } from '@/components/ui/button';

type DialogState =
  | { kind: 'add' }
  | { kind: 'rename'; connection: ConnectionView }
  | { kind: 'replace-key'; connection: ConnectionView }
  | { kind: 'delete'; connection: ConnectionView }
  | null;

export function AIGatewayPage({
  focusHeadingRequest = false,
  onFocusHeadingRequestHandled,
}: {
  focusHeadingRequest?: boolean;
  onFocusHeadingRequestHandled?: () => void;
} = {}) {
  const snapshotQuery = useAIGatewaySnapshot();
  const snapshot = snapshotQuery.snapshot;
  const isReady = snapshot?.gateway.state === 'ready';
  const isEnabled = isReady && snapshot?.enabled === true;
  const modelsQuery = useAIGatewayModels(isEnabled);
  const mutations = useAIGatewayMutations();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [announcement, setAnnouncement] = useState('');
  const [keyReplacementReset, setKeyReplacementReset] = useState<{
    connectionId: string;
    version: number;
  } | null>(null);
  const [modelQuery, setModelQuery] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusHeadingRef = useRef(false);
  const lastSnapshotErrorMessageRef = useRef<string | null>(null);
  const snapshotErrorMessage = snapshotQuery.error?.message;
  useEffect(() => {
    if (snapshotQuery.isError) {
      lastSnapshotErrorMessageRef.current =
        snapshotErrorMessage ?? 'Failed to fetch gateway snapshot.';
    } else if (snapshot) {
      lastSnapshotErrorMessageRef.current = null;
    }
  }, [snapshot, snapshotErrorMessage, snapshotQuery.isError]);

  const connectionsById = useMemo(
    () => new Map((snapshot?.connections ?? []).map((connection) => [connection.id, connection])),
    [snapshot?.connections]
  );

  const retryingInitialError =
    !snapshot &&
    lastSnapshotErrorMessageRef.current !== null &&
    (snapshotQuery.isError || snapshotQuery.isFetching);
  const initialLoading = snapshotQuery.isLoading && !snapshot && !retryingInitialError;
  const headingVisible =
    !initialLoading && (snapshotQuery.isError || retryingInitialError || snapshot !== undefined);

  useEffect(() => {
    if (dialog !== null || !headingVisible) return;
    if (!focusHeadingRequest && !focusHeadingRef.current) return;
    const heading = headingRef.current;
    if (!heading) return;
    focusHeadingRef.current = false;
    const timer = window.setTimeout(() => {
      heading.focus();
      if (focusHeadingRequest) onFocusHeadingRequestHandled?.();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    dialog,
    headingVisible,
    focusHeadingRequest,
    onFocusHeadingRequestHandled,
    snapshot?.connections.length,
  ]);

  const showAddButton = isEnabled && (snapshot?.connections.length ?? 0) > 0;
  const connections = snapshot?.connections ?? [];
  const trafficAnnouncement = useTrafficAnnouncement({
    visible: isEnabled,
    summary: snapshot?.traffic.summary,
    recent: snapshot?.traffic.recent ?? [],
  });
  const keyRotationAnnouncement = useKeyRotationAnnouncement({
    visible: isEnabled,
    keyRotations: snapshot?.keyRotations,
  });

  const handleSaved = (connection: ConnectionView, nextAnnouncement: string) => {
    if (dialog?.kind === 'replace-key' && dialog.connection.id === connection.id) {
      setKeyReplacementReset((prev) => ({
        connectionId: connection.id,
        version: (prev?.version ?? 0) + 1,
      }));
    }
    setDialog(null);
    setAnnouncement(nextAnnouncement);
  };

  const handleDeleted = (connection: ConnectionView) => {
    if ((snapshot?.connections.length ?? 0) <= 1) {
      focusHeadingRef.current = true;
    }
    setDialog(null);
    setAnnouncement(`${connection.label} deleted.`);
  };

  const handleToggled = (connection: ConnectionView, nextEnabled: boolean, ok: boolean) => {
    if (!ok) return;
    setAnnouncement(nextEnabled ? `${connection.label} enabled.` : `${connection.label} disabled.`);
  };

  const commonFormProps = {
    connections,
    createConnection: mutations.createConnection,
    renameConnection: mutations.renameConnection,
    replaceConnectionKey: mutations.replaceConnectionKey,
    onClose: () => setDialog(null),
    onSaved: handleSaved,
  };

  const headingRow = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2
        id="ai-gateway-heading"
        ref={headingRef}
        tabIndex={-1}
        className="text-lg font-medium tracking-tight outline-none"
      >
        AI Gateway
      </h2>
      {showAddButton ? (
        <Button type="button" size="sm" onClick={() => setDialog({ kind: 'add' })}>
          <Plus className="size-4" aria-hidden="true" />
          Add connection
        </Button>
      ) : null}
    </div>
  );

  let body: React.ReactNode = null;
  if (initialLoading) {
    body = <AIGatewayLoadingSkeleton />;
  } else if (snapshotQuery.isError || retryingInitialError) {
    body = (
      <>
        {headingRow}
        <AIGatewayErrorState
          title="Couldn't load AI Gateway"
          message={
            snapshotErrorMessage ??
            lastSnapshotErrorMessageRef.current ??
            'Failed to fetch gateway snapshot.'
          }
          isRetrying={snapshotQuery.isFetching}
          onRetry={snapshotQuery.refetch}
        />
      </>
    );
  } else if (snapshot && snapshot.gateway.state === 'error') {
    body = (
      <>
        {headingRow}
        <AIGatewayErrorState
          title="Gateway unavailable"
          message={snapshot.gateway.message}
          isRetrying={snapshotQuery.isFetching}
          onRetry={snapshotQuery.refetch}
        />
      </>
    );
  } else if (snapshot && snapshot.gateway.state === 'stopped') {
    body = (
      <>
        {headingRow}
        <AIGatewayErrorState
          title="Gateway stopped"
          message="The AI Gateway is not running. Restart the daemon to start it."
          isRetrying={snapshotQuery.isFetching}
          onRetry={snapshotQuery.refetch}
        />
      </>
    );
  } else if (snapshot && snapshot.gateway.state === 'ready' && !snapshot.enabled) {
    body = (
      <>
        {headingRow}
        <AIGatewayEmptyState onAdd={() => setDialog({ kind: 'add' })} />
      </>
    );
  } else if (snapshot && snapshot.gateway.state === 'ready' && snapshot.enabled) {
    body = (
      <>
        {headingRow}
        <GatewayStatusBanner port={snapshot.gateway.port} />
        <div className="grid w-full grid-cols-1 gap-4 sm:gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
          <TrafficSummary summary={snapshot.traffic.summary} />
          <KeyRotationsPanel view={snapshot.keyRotations} />
        </div>
        <div className="grid w-full grid-cols-1 gap-4 sm:gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex min-w-0 flex-col gap-4 sm:gap-6">
            <ConnectionsPanel
              connections={snapshot.connections}
              statuses={snapshot.statuses}
              keyChecks={snapshot.keyChecks}
              setConnectionEnabled={mutations.setConnectionEnabled}
              checkConnectionKey={mutations.checkConnectionKey}
              keyReplacementReset={keyReplacementReset}
              onToggled={handleToggled}
              onRename={(connection) => setDialog({ kind: 'rename', connection })}
              onReplaceKey={(connection) => setDialog({ kind: 'replace-key', connection })}
              onDelete={(connection) => setDialog({ kind: 'delete', connection })}
            />
            <ModelPrecedencePanel
              models={modelsQuery.models}
              warning={modelsQuery.warning}
              isLoading={modelsQuery.isLoading}
              isError={modelsQuery.isError}
              error={modelsQuery.error}
              isFetching={modelsQuery.isFetching}
              onRetryModels={modelsQuery.refetch}
              filter={modelQuery}
              onFilterChange={setModelQuery}
              connections={snapshot.connections}
              connectionsById={connectionsById}
              onSetPrecedence={mutations.setPrecedence}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-4 sm:gap-6 xl:sticky xl:top-6 xl:self-start">
            <RecentTrafficList entries={snapshot.traffic.recent} />
            <FailoverEventsList events={snapshot.failoverEvents} />
          </div>
        </div>
      </>
    );
  } else {
    body = <AIGatewayLoadingSkeleton />;
  }

  return (
    <section className="mx-auto flex w-full max-w-[1400px] flex-1 flex-col gap-4 overflow-y-auto p-4 sm:gap-6 sm:p-6">
      {body}
      {dialog?.kind === 'add' ? (
        <ConnectionForm key="add:new" mode="add" {...commonFormProps} />
      ) : null}
      {dialog?.kind === 'rename' ? (
        <ConnectionForm
          key={`rename:${dialog.connection.id}`}
          mode="rename"
          connection={dialog.connection}
          {...commonFormProps}
        />
      ) : null}
      {dialog?.kind === 'replace-key' ? (
        <ConnectionForm
          key={`replace-key:${dialog.connection.id}`}
          mode="replace-key"
          connection={dialog.connection}
          {...commonFormProps}
        />
      ) : null}
      {dialog?.kind === 'delete' ? (
        <DeleteConnectionDialog
          key={`delete:${dialog.connection.id}`}
          connection={dialog.connection}
          open
          isLastConnection={connections.length <= 1}
          onClose={() => setDialog(null)}
          onDeleted={handleDeleted}
          deleteConnection={mutations.deleteConnection}
        />
      ) : null}
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {trafficAnnouncement}
      </p>
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {keyRotationAnnouncement}
      </p>
    </section>
  );
}
