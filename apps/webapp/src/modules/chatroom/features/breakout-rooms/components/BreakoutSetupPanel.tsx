'use client';

import {
  BREAKOUT_PROVIDERS,
  isBreakoutProvisioningStalled,
} from '@workspace/backend/src/domain/entities/breakout-room';
import { RotateCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { CopyButton } from '../../../components/CopyButton';
import { MachineCapabilitiesRefreshButton } from '../../../components/MachineCapabilitiesRefreshButton';
import { useNow } from '../../machines/lib/useNow';
import { useBreakoutRoomActions } from '../hooks/useBreakoutRoomActions';
import { useBreakoutAvailability } from '../hooks/useBreakoutRooms';
import {
  breakoutErrorCode,
  breakoutSetupHeadline,
  failedDuringStageCopy,
  lifecycleErrorCopy,
  lifecycleErrorRemedy,
  provisioningStepCopy,
  restartDisabledReason,
  restartErrorCopy,
  stageElapsedCopy,
  stalledReasonCopy,
  type BreakoutRoomContext,
} from '../lib/breakoutCopy';
import { BREAKOUT_STATUS_DOT_BASE } from '../lib/breakoutStatusDisplay';

import { InlineFeedback } from '@/components/inline-feedback';
import { Button } from '@/components/ui/button';

const SETUP_DOT: Record<'starting' | 'stalled' | 'failed' | 'machine_offline', string> = {
  starting: 'bg-chatroom-status-info animate-chatroom-status-pulse',
  stalled: 'bg-chatroom-status-warning',
  failed: 'bg-chatroom-status-error',
  machine_offline: 'bg-chatroom-text-muted opacity-60',
};

type SetupState = 'starting' | 'stalled' | 'failed' | 'machine_offline';

const SETUP_HEADING: Record<SetupState, string> = {
  starting: 'Setup in progress',
  stalled: 'Setup stalled',
  failed: 'Setup failed',
  machine_offline: 'Machine offline',
};

// Render one explicit message for each visible setup state.
// fallow-ignore-next-line complexity
function SetupStateMessage({
  state,
  context,
  remedy,
}: {
  state: SetupState;
  context: BreakoutRoomContext;
  remedy: ReturnType<typeof lifecycleErrorRemedy>;
}) {
  if (state === 'starting') {
    return (
      <p className="mt-1 text-xs text-chatroom-text-secondary">
        You can read and send messages while setup finishes.
      </p>
    );
  }
  if (state === 'stalled') {
    return (
      <div className="mt-1">
        <InlineFeedback
          data-testid="breakout-setup-stalled"
          feedback={{
            id: 1,
            tone: 'warning',
            message: stalledReasonCopy(context.provisioningStep, context.machineName),
          }}
        />
      </div>
    );
  }
  if (state === 'failed') {
    return (
      <div className="mt-1">
        <InlineFeedback
          data-testid="breakout-setup-failure"
          feedback={{
            id: 1,
            tone: 'error',
            title: breakoutSetupHeadline(remedy),
            message: lifecycleErrorCopy(context.lifecycleError?.code),
          }}
        />
      </div>
    );
  }
  return (
    <div className="mt-1">
      <InlineFeedback
        data-testid="breakout-setup-offline"
        feedback={{
          id: 1,
          tone: 'warning',
          message: `${context.machineName} is offline. Restart is available when it reconnects.`,
        }}
      />
    </div>
  );
}

function SetupPanelActions({
  state,
  context,
  availability,
  remedy,
  showRefresh,
  canRestart,
  restartReason,
  restarting,
  onOpenParent,
  onRestart,
}: {
  state: SetupState;
  context: BreakoutRoomContext;
  availability: ReturnType<typeof useBreakoutAvailability>;
  remedy: ReturnType<typeof lifecycleErrorRemedy>;
  showRefresh: boolean;
  canRestart: boolean;
  restartReason: string | null;
  restarting: boolean;
  onOpenParent: () => void;
  onRestart: () => void;
}) {
  if (state === 'machine_offline') return null;
  return (
    <div
      data-testid="breakout-setup-actions"
      aria-busy={restarting || undefined}
      className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end"
    >
      {restarting ? (
        <Button type="button" size="sm" disabled aria-busy="true" className="w-full sm:w-auto">
          <RotateCw size={12} className="animate-spin" aria-hidden /> Restarting…
        </Button>
      ) : (
        <>
          <SetupRemedyActions
            context={context}
            availability={availability}
            remedy={remedy}
            showRefresh={showRefresh}
            onOpenParent={onOpenParent}
          />
          <SetupRestartButton
            canRestart={canRestart}
            restartReason={restartReason}
            onRestart={onRestart}
          />
        </>
      )}
    </div>
  );
}

// Keep remedy controls adjacent to the remedy copy they support.
// fallow-ignore-next-line complexity
function SetupRemedyActions({
  context,
  availability,
  remedy,
  showRefresh,
  onOpenParent,
}: {
  context: BreakoutRoomContext;
  availability: ReturnType<typeof useBreakoutAvailability>;
  remedy: ReturnType<typeof lifecycleErrorRemedy>;
  showRefresh: boolean;
  onOpenParent: () => void;
}) {
  return (
    <>
      {showRefresh ? (
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-secondary">
            Refresh capabilities
          </span>
          <MachineCapabilitiesRefreshButton
            chatroomId={context.parentChatroomId}
            machineId={context.machineId}
            daemonConnected={availability?.machineOnline ?? false}
            linkedToChatroom
          />
        </div>
      ) : null}
      {remedy === 'store_credential' && availability ? (
        <div className="space-y-2 min-w-0">
          {BREAKOUT_PROVIDERS.filter(
            (provider) => !availability.credentials[provider].configured
          ).map((provider) => {
            const command = availability.credentialCommands[provider];
            return (
              <div
                key={provider}
                data-testid={`breakout-credential-command-${provider}`}
                className="flex min-w-0 flex-wrap items-center gap-2"
              >
                <code className="break-all border border-chatroom-border bg-chatroom-bg-tertiary px-2 py-1.5 font-mono text-xs text-chatroom-status-success">
                  {command}
                </code>
                <CopyButton text={command} label="Command" copiedLabel="Copied" variant="compact" />
              </div>
            );
          })}
        </div>
      ) : null}
      {remedy === 'free_capacity' ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onOpenParent}
          className="w-full focus-visible:ring-2 focus-visible:ring-chatroom-accent sm:w-auto"
        >
          Open parent chatroom
        </Button>
      ) : null}
    </>
  );
}

function SetupRestartButton({
  canRestart,
  restartReason,
  onRestart,
}: {
  canRestart: boolean;
  restartReason: string | null;
  onRestart: () => void;
}) {
  if (!canRestart) return null;
  return (
    <Button
      type="button"
      size="sm"
      disabled={restartReason !== null}
      title={restartReason ?? 'Restart room'}
      onClick={onRestart}
      className="w-full focus-visible:ring-2 focus-visible:ring-chatroom-accent sm:w-auto"
    >
      <RotateCw size={12} aria-hidden /> Restart room
    </Button>
  );
}

function SetupHeader({
  state,
  context,
  stageLine,
  elapsedMs,
}: {
  state: SetupState;
  context: BreakoutRoomContext;
  stageLine: string;
  elapsedMs: number;
}) {
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span aria-hidden className={`${BREAKOUT_STATUS_DOT_BASE} ${SETUP_DOT[state]}`} />
        <h2
          id="breakout-setup-heading"
          className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted"
        >
          {SETUP_HEADING[state]}
        </h2>
        <span
          data-testid="breakout-setup-stage"
          className="hidden min-w-0 flex-1 truncate text-[10px] text-chatroom-text-secondary md:block"
        >
          {stageLine}
        </span>
        {context.displayStatus === 'starting' ? (
          <span
            data-testid="breakout-setup-elapsed"
            className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-chatroom-text-muted"
          >
            {stageElapsedCopy(elapsedMs)}
          </span>
        ) : null}
      </div>
      <p
        data-testid="breakout-setup-stage-mobile"
        className="mt-0.5 truncate text-[10px] text-chatroom-text-secondary md:hidden"
      >
        {stageLine}
      </p>
    </>
  );
}

function SetupPanelFooter({
  state,
  context,
  canRestart,
  restartReason,
  restarting,
  restartError,
}: {
  state: SetupState;
  context: BreakoutRoomContext;
  canRestart: boolean;
  restartReason: string | null;
  restarting: boolean;
  restartError: string | null;
}) {
  return (
    <>
      <RestartReasonText reason={restartReason} canRestart={canRestart} restarting={restarting} />
      <RestartErrorText error={restartError} />
      <DaemonReport state={state} context={context} />
    </>
  );
}

function RestartReasonText({
  reason,
  canRestart,
  restarting,
}: {
  reason: string | null;
  canRestart: boolean;
  restarting: boolean;
}) {
  if (!reason || !canRestart || restarting) return null;
  return (
    <p
      data-testid="breakout-setup-restart-reason"
      role="status"
      className="mt-1 text-right text-[10px] text-chatroom-status-warning"
    >
      {reason}
    </p>
  );
}

function RestartErrorText({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p
      data-testid="breakout-setup-restart-error"
      role="alert"
      className="mt-1 text-right text-[10px] text-chatroom-status-error"
    >
      {error}
    </p>
  );
}

function DaemonReport({ state, context }: { state: SetupState; context: BreakoutRoomContext }) {
  const message = state === 'failed' ? context.lifecycleError?.message : undefined;
  if (!message) return null;
  return (
    <p
      data-testid="breakout-setup-daemon-message"
      className="mt-1 line-clamp-3 break-words font-mono text-[10px] leading-4 text-chatroom-text-muted"
    >
      Daemon report: {message}
    </p>
  );
}

function SetupMachineName({ state, machineName }: { state: SetupState; machineName: string }) {
  if (state === 'starting') return null;
  return <p className="mt-1 text-[10px] text-chatroom-text-muted">Machine: {machineName}</p>;
}

export interface BreakoutSetupPanelProps {
  context: BreakoutRoomContext;
  /** Route to the parent chatroom; the free-capacity remedy uses it. */
  onOpenParent: () => void;
}

// Apply the shared stall rule before choosing the setup presentation.
// fallow-ignore-next-line complexity
function deriveSetupState(
  context: BreakoutRoomContext,
  machineOnline: boolean | undefined,
  machineMatches: boolean,
  now: number
) {
  const stalled = isBreakoutProvisioningStalled(context, now);
  const machineOffline =
    context.displayStatus === 'machine_offline' || (machineMatches && machineOnline === false);
  const state: SetupState = machineOffline
    ? 'machine_offline'
    : stalled
      ? 'stalled'
      : context.displayStatus === 'failed'
        ? 'failed'
        : 'starting';
  return { stalled, machineOffline, state };
}

// Expose refresh and restart only when their machine and lifecycle checks pass.
// fallow-ignore-next-line complexity
function derivePanelActions(
  context: BreakoutRoomContext,
  machineMatches: boolean,
  stalled: boolean,
  machineOffline: boolean,
  remedy: ReturnType<typeof lifecycleErrorRemedy>
) {
  return {
    showRefresh: machineMatches && (remedy === 'fix_docker' || remedy === 'store_credential'),
    canRestart: !machineOffline && (stalled || context.displayStatus === 'failed'),
  };
}

// Keep the setup band mounted around its status, inline remedies, and restart controls.
// fallow-ignore-next-line complexity
export function BreakoutSetupPanel({ context, onOpenParent }: BreakoutSetupPanelProps) {
  const now = useNow(15_000);
  const availability = useBreakoutAvailability(context.parentChatroomId);
  const { restartRoom } = useBreakoutRoomActions();
  const [restarting, setRestarting] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);

  const remedy = lifecycleErrorRemedy(context.lifecycleError?.code);
  const machineMatches = availability?.machineId === context.machineId;
  const { stalled, machineOffline, state } = deriveSetupState(
    context,
    availability?.machineOnline,
    machineMatches,
    now
  );
  const { showRefresh, canRestart } = derivePanelActions(
    context,
    machineMatches,
    stalled,
    machineOffline,
    remedy
  );
  const restartReason = restartDisabledReason(context, availability);
  const elapsedMs = Math.max(0, now - context.lifecycleUpdatedAt);
  const stageLine =
    context.displayStatus === 'failed'
      ? failedDuringStageCopy(context.provisioningStep)
      : provisioningStepCopy(context.provisioningStep);

  useEffect(() => {
    setRestartError(null);
  }, [context.lifecycleUpdatedAt, context.displayStatus]);

  const handleRestart = useCallback(async () => {
    setRestartError(null);
    setRestarting(true);
    try {
      await restartRoom(context.chatroomId);
    } catch (error) {
      setRestartError(restartErrorCopy(breakoutErrorCode(error)));
    } finally {
      setRestarting(false);
    }
  }, [restartRoom, context.chatroomId]);

  return (
    <section
      data-slot="breakout-setup-panel"
      data-testid="breakout-setup-panel"
      data-state={state}
      aria-labelledby="breakout-setup-heading"
      className="max-h-[288px] min-h-16 shrink-0 overflow-y-auto border-b-2 border-chatroom-border bg-chatroom-bg-secondary px-3 py-2.5"
    >
      <SetupHeader state={state} context={context} stageLine={stageLine} elapsedMs={elapsedMs} />

      <SetupStateMessage state={state} context={context} remedy={remedy} />

      <SetupMachineName state={state} machineName={context.machineName} />

      <SetupPanelActions
        state={state}
        context={context}
        availability={availability}
        remedy={remedy}
        showRefresh={showRefresh}
        canRestart={canRestart}
        restartReason={restartReason}
        restarting={restarting}
        onOpenParent={onOpenParent}
        onRestart={handleRestart}
      />

      <SetupPanelFooter
        state={state}
        context={context}
        canRestart={canRestart}
        restartReason={restartReason}
        restarting={restarting}
        restartError={restartError}
      />
    </section>
  );
}
