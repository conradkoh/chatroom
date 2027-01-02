import {
  DAEMON_STATE_LABELS,
  describeDaemonFailure,
  describePrerequisiteReason,
  formatLastRestart,
  visiblePrerequisiteRows,
} from '@workspace/shared/domain/daemon-lifecycle';
import type {
  DaemonState,
  DaemonStatusSnapshot,
  PrerequisiteCheck,
} from '@workspace/shared/domain/daemon-lifecycle';
import {
  AlertCircle,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCw,
  Settings,
  SquareTerminal,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { CopyCommandButton } from './CopyCommandButton';
import { Button } from './ui/button';
import type {
  DaemonActionKind,
  DaemonPrimaryAction,
  DaemonStateTone,
  DaemonSurfaceActions,
} from '../../shared/daemon-contract';
import {
  getDaemonConfirmation,
  getDaemonFallback,
  getDaemonPrimaryAction,
  getDaemonStateTone,
  getPrerequisiteActionLabel,
} from '../../shared/daemon-status';
import { SHELL_COPY } from '../../shared/shell-contract';

import { cn } from '@/lib/utils';

const TONE: Record<DaemonStateTone, { dot: string; label: string }> = {
  muted: { dot: 'bg-chatroom-text-muted', label: 'text-chatroom-text-muted' },
  warning: { dot: 'bg-chatroom-status-warning', label: 'text-chatroom-status-warning' },
  success: { dot: 'bg-chatroom-status-success', label: 'text-chatroom-status-success' },
  info: { dot: 'bg-chatroom-status-info', label: 'text-chatroom-status-info' },
  error: { dot: 'bg-chatroom-status-error', label: 'text-chatroom-status-error' },
};

const IN_FLIGHT = {
  start: SHELL_COPY.daemon.actions.starting,
  restart: SHELL_COPY.daemon.actions.restarting,
  update: SHELL_COPY.daemon.actions.updating,
} as const;

const RUNNING_STATES: readonly DaemonState[] = [
  'running_and_current',
  'running_and_update_available',
];

type Props = {
  snapshot: DaemonStatusSnapshot;
  daemonAction: DaemonActionKind | null;
  actions: DaemonSurfaceActions;
  terminalGuidance?: string;
};

// fallow-ignore-next-line complexity
export function DaemonStatusSurface({ snapshot, daemonAction, actions, terminalGuidance }: Props) {
  const [pending, setPending] = useState<{ action: DaemonActionKind; state: DaemonState } | null>(
    null
  );
  const cardRef = useRef<HTMLElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const restorePrimaryFocus = useRef(false);

  const primary = getDaemonPrimaryAction(snapshot, daemonAction);
  const fallback = getDaemonFallback(snapshot);
  const rows = visiblePrerequisiteRows(snapshot);
  const tone = TONE[getDaemonStateTone(snapshot.state)];
  const inFlight = daemonAction !== null;
  const confirming =
    pending !== null && !inFlight && pending.state === snapshot.state ? pending : null;
  const checking = snapshot.state === 'unknown';
  const derivedStarting = snapshot.state === 'starting' && !inFlight;
  const showFailure =
    snapshot.state === 'failed' &&
    snapshot.failure !== null &&
    snapshot.failure.code !== 'PREREQUISITE_MISSING';
  const showNotice = RUNNING_STATES.includes(snapshot.state) && snapshot.restart.count > 0;
  const showSecondaryRestart =
    snapshot.state === 'running_and_update_available' && !inFlight && snapshot.actions.canRestart;

  // Focus moves to the confirm button when the confirmation mounts. On unmount, focus
  // returns to the remounted primary button, or to the card when it does not render.
  const captureConfirmFocus = useCallback((block: HTMLDivElement | null) => {
    if (block !== null) {
      confirmRef.current?.focus();
      return;
    }
    restorePrimaryFocus.current = true;
    queueMicrotask(() => {
      if (!restorePrimaryFocus.current) return;
      restorePrimaryFocus.current = false;
      cardRef.current?.focus();
    });
  }, []);

  const attachPrimaryButton = useCallback((button: HTMLButtonElement | null) => {
    if (button === null || !restorePrimaryFocus.current) return;
    restorePrimaryFocus.current = false;
    if (!button.disabled) button.focus();
    else cardRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!inFlight) return;
    restorePrimaryFocus.current = false;
    cardRef.current?.focus();
  }, [inFlight]);

  const cancel = () => setPending(null);
  const confirm = (action: DaemonActionKind) => {
    setPending(null);
    if (action === 'start') actions.start();
    else if (action === 'restart') actions.restart();
    else actions.update();
  };

  const restartSentence = (() => {
    const { count, lastRestartAt } = snapshot.restart;
    const head = SHELL_COPY.daemon.restartNotice.count(count);
    return lastRestartAt === null
      ? `${head} ${SHELL_COPY.daemon.restartNotice.lastRestartUnknown}`
      : `${head} ${SHELL_COPY.daemon.restartNotice.lastRestart(formatLastRestart(lastRestartAt))}`;
  })();

  return (
    <section
      ref={cardRef}
      tabIndex={-1}
      aria-label={SHELL_COPY.daemon.sectionLabel}
      className="w-full rounded-none border border-chatroom-border bg-chatroom-bg-secondary p-3 text-left outline-none"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && confirming !== null) {
          event.preventDefault();
          cancel();
        }
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn('size-1.5 shrink-0', tone.dot)} aria-hidden="true" />
          <span className={cn('truncate text-xs font-bold uppercase tracking-wider', tone.label)}>
            {DAEMON_STATE_LABELS[snapshot.state]}
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 px-2"
          disabled={checking || inFlight}
          onClick={() => actions.refresh()}
        >
          {checking ? (
            <Loader2
              className="size-3.5 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
          ) : (
            <RefreshCw className="size-3.5" aria-hidden="true" />
          )}
          {checking ? SHELL_COPY.daemon.checking : SHELL_COPY.daemon.checkAgain}
        </Button>
      </div>

      <dl className="mt-2 grid grid-cols-3 gap-2">
        <Fact label={SHELL_COPY.daemon.facts.installedCli} value={snapshot.cliVersion} />
        <Fact label={SHELL_COPY.daemon.facts.daemonVersion} value={snapshot.daemonVersion} />
        <Fact label={SHELL_COPY.daemon.facts.latestCli} value={snapshot.latestVersion} />
      </dl>

      <div className="mt-1 flex min-w-0 items-baseline gap-1.5">
        <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
          {SHELL_COPY.daemon.checkedUrlLabel}
        </span>
        <span className="min-w-0 break-all font-mono text-xs text-chatroom-text-secondary">
          {snapshot.daemonUrl}
        </span>
      </div>

      {showNotice && (
        <div className="mt-2 border-t border-chatroom-border pt-2">
          <p className="flex items-start gap-1.5 text-xs text-chatroom-text-secondary">
            <RotateCw
              className={cn(
                'mt-0.5 size-3.5 shrink-0',
                snapshot.restart.consecutive > 0
                  ? 'text-chatroom-status-warning'
                  : 'text-chatroom-text-muted'
              )}
              aria-hidden="true"
            />
            <span className="min-w-0">{restartSentence}</span>
          </p>
          {snapshot.restart.consecutive > 0 && (
            <p className="mt-1 text-xs text-chatroom-status-warning">
              {SHELL_COPY.daemon.restartNotice.streak(
                snapshot.restart.consecutive,
                snapshot.restart.limit
              )}
            </p>
          )}
        </div>
      )}

      {rows.length > 0 && (
        <div className="mt-2 border-t border-chatroom-border pt-2">
          <p className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
            {SHELL_COPY.daemon.prerequisitesLabel}
          </p>
          <ul className="mt-1 flex flex-col">
            {rows.map((check) => (
              <PrerequisiteRow
                key={check.id}
                check={check}
                daemonUrl={snapshot.daemonUrl}
                primary={primary}
                actions={actions}
              />
            ))}
          </ul>
        </div>
      )}

      {showFailure && snapshot.failure !== null && (
        <p
          role="alert"
          className="mt-2 flex items-start gap-1.5 text-xs font-medium text-chatroom-status-error"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {describeDaemonFailure(
            snapshot.failure.code,
            snapshot.failure.detail,
            snapshot.restart.limit
          )}
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {confirming !== null ? (
          <div
            ref={captureConfirmFocus}
            className="w-full border border-chatroom-border-strong bg-chatroom-bg-tertiary p-3"
          >
            {(() => {
              const confirmation = getDaemonConfirmation(snapshot, confirming.action);
              return (
                <>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-primary">
                    {confirmation.title}
                  </p>
                  <p className="mt-1.5 text-xs text-chatroom-text-secondary">
                    {confirmation.effect}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button
                      ref={confirmRef}
                      type="button"
                      size="sm"
                      onClick={() => confirm(confirming.action)}
                    >
                      {confirmation.confirm}
                    </Button>
                    <Button type="button" variant="outline" size="sm" onClick={cancel}>
                      {SHELL_COPY.daemon.confirm.cancel}
                    </Button>
                  </div>
                </>
              );
            })()}
          </div>
        ) : inFlight ? (
          <Button type="button" variant="outline" size="sm" disabled>
            <Loader2
              className="size-3.5 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            {IN_FLIGHT[daemonAction]}
          </Button>
        ) : derivedStarting ? (
          <p className="flex items-start gap-1.5 text-xs text-chatroom-text-secondary">
            <Loader2
              className="mt-0.5 size-3.5 shrink-0 animate-spin text-chatroom-status-info motion-reduce:animate-none"
              aria-hidden="true"
            />
            <span className="min-w-0">{SHELL_COPY.daemon.supervisorStartingNote}</span>
          </p>
        ) : (
          <>
            {primary.kind === 'in_app' && (
              <Button
                ref={attachPrimaryButton}
                type="button"
                size="sm"
                onClick={() => setPending({ action: primary.action, state: snapshot.state })}
              >
                {primary.label}
              </Button>
            )}
            {showSecondaryRestart && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPending({ action: 'restart', state: snapshot.state })}
              >
                {SHELL_COPY.daemon.actions.restart}
              </Button>
            )}
          </>
        )}
      </div>

      {fallback !== null && (
        <div className="mt-3 border border-chatroom-border bg-chatroom-bg-tertiary p-3">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
            <SquareTerminal className="size-3.5 shrink-0" aria-hidden="true" />
            {fallback.label}
          </div>
          <div className="mt-1.5 flex items-start justify-between gap-2">
            <code className="min-w-0 flex-1 select-all break-all font-mono text-xs font-bold text-chatroom-text-primary">
              {fallback.command}
            </code>
            <CopyCommandButton
              text={fallback.command}
              label={SHELL_COPY.copyCommand}
              variant={primary.kind === 'copy' ? 'default' : 'outline'}
            />
          </div>
          <p className="mt-1.5 text-xs text-chatroom-text-secondary">
            {terminalGuidance ?? SHELL_COPY.daemon.fallback.guidance}
          </p>
        </div>
      )}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
        {label}
      </dt>
      <dd
        className={cn(
          'truncate font-mono text-xs tabular-nums',
          value === null ? 'text-chatroom-text-muted' : 'text-chatroom-text-primary'
        )}
      >
        {value ?? SHELL_COPY.daemon.unknownValue}
      </dd>
    </div>
  );
}

function PrerequisiteRow({
  check,
  daemonUrl,
  primary,
  actions,
}: {
  check: PrerequisiteCheck;
  daemonUrl: string;
  primary: DaemonPrimaryAction;
  actions: DaemonSurfaceActions;
}) {
  const label = getPrerequisiteActionLabel(check);
  const isPrimary = primary.kind === 'prerequisite' && primary.prerequisiteId === check.id;
  const action = check.action;
  return (
    <li className="flex items-center justify-between gap-3 border-b border-chatroom-border py-1.5 last:border-b-0">
      <span className="flex min-w-0 items-start gap-1.5 text-xs text-chatroom-text-primary">
        <span className="mt-1 size-1.5 shrink-0 bg-chatroom-status-warning" aria-hidden="true" />
        <span className="min-w-0">
          {check.reason === null ? '' : describePrerequisiteReason(check.reason, daemonUrl)}
        </span>
      </span>
      {action !== null && label !== null && action.kind === 'copy_command' && (
        <CopyCommandButton
          text={action.command}
          label={label}
          variant={isPrimary ? 'default' : 'outline'}
        />
      )}
      {action !== null && label !== null && action.kind !== 'copy_command' && (
        <Button
          type="button"
          variant={isPrimary ? 'default' : 'outline'}
          size="sm"
          className="h-7 shrink-0 px-2"
          onClick={() =>
            action.kind === 'open_url' ? actions.openUrl(action.url) : actions.openSettings()
          }
        >
          {action.kind === 'open_url' ? (
            <ExternalLink className="size-3.5" aria-hidden="true" />
          ) : (
            <Settings className="size-3.5" aria-hidden="true" />
          )}
          {label}
        </Button>
      )}
    </li>
  );
}
