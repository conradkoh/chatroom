'use client';

import { BREAKOUT_PROVIDERS } from '@workspace/backend/src/domain/entities/breakout-room';

import { CopyButton } from '../../../components/CopyButton';
import { MachineCapabilitiesRefreshButton } from '../../../components/MachineCapabilitiesRefreshButton';
import {
  blockedReasonCopy,
  type BreakoutAvailability,
  type BreakoutBlockedReason,
} from '../lib/breakoutCopy';

import { InlineFeedback } from '@/components/inline-feedback';
import { Button } from '@/components/ui/button';

/**
 * The one notice for the current availability blocker. Warning tone for Docker, the breakout
 * credential and the two caps; info tone for the rest. `variant` only changes the outer
 * spacing: the list owns its gutter, the dialog already has padding.
 */
const WARNING_REASONS: ReadonlySet<BreakoutBlockedReason> = new Set([
  'docker_not_installed',
  'docker_engine_down',
  'docker_unknown',
  'no_breakout_credential',
  'running_cap_reached',
  'active_cap_reached',
]);

function isDockerReason(reason: BreakoutBlockedReason): boolean {
  return (
    reason === 'docker_not_installed' ||
    reason === 'docker_engine_down' ||
    reason === 'docker_unknown'
  );
}

// fallow-ignore-next-line complexity
export function BreakoutAvailabilityNotice({
  availability,
  variant,
  onOpenWorkspaceSettings,
}: {
  availability: BreakoutAvailability;
  variant: 'list' | 'dialog';
  onOpenWorkspaceSettings?: () => void;
}) {
  const reason = availability.blockedReason;
  if (!reason) return null;

  const message = blockedReasonCopy(reason, {
    machineName: availability.machineName,
    runningRoomNames: availability.runningRoomNames,
    runningCap: availability.runningCap,
  });

  return (
    <div
      data-testid="breakout-availability-notice"
      data-blocked-reason={reason}
      className={variant === 'list' ? 'mx-3 mt-3 space-y-2' : 'space-y-2'}
    >
      <InlineFeedback
        feedback={{ id: 1, tone: WARNING_REASONS.has(reason) ? 'warning' : 'info', message }}
      />

      {isDockerReason(reason) && availability.machineId ? (
        <div className="flex items-center justify-end gap-2">
          <MachineCapabilitiesRefreshButton
            chatroomId={availability.parentChatroomId}
            machineId={availability.machineId}
            daemonConnected={availability.machineOnline}
            linkedToChatroom
          />
        </div>
      ) : null}

      {reason === 'no_breakout_credential' ? (
        <div className="space-y-2">
          {BREAKOUT_PROVIDERS.filter(
            (provider) => !availability.credentials[provider].configured
          ).map((provider) => {
            const command = availability.credentialCommands[provider];
            return (
              <div
                key={provider}
                data-testid={`breakout-credential-command-${provider}`}
                className="flex flex-wrap items-center gap-2"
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

      {reason === 'parent_no_primary_workspace' && onOpenWorkspaceSettings ? (
        <div className="flex justify-end">
          <Button type="button" variant="outline" size="xs" onClick={onOpenWorkspaceSettings}>
            Open workspace settings
          </Button>
        </div>
      ) : null}
    </div>
  );
}
