'use client';

import { BatteryFull, BatteryLow, BatteryMedium, Plug } from 'lucide-react';

import { useDaemonConnected } from '@/hooks/useDaemonConnected';
import { useMachineHostPower, type MachineHostPower } from '@/hooks/useMachineHostPower';
import { cn } from '@/lib/utils';

/** Percent below which a reading on battery (or with unknown AC) uses the error tone. */
// Exported as the threshold contract for the indicator tests.
// fallow-ignore-next-line unused-export
export const HOST_POWER_LOW_BATTERY_PERCENT = 20;

const FULL_BATTERY_PERCENT = 80;
const MEDIUM_BATTERY_PERCENT = 40;

function acLabel(power: MachineHostPower): string | null {
  if (power.onAcPower === true) return 'On AC power';
  if (power.onAcPower === false) return 'On battery';
  return null;
}

function powerSummary(power: MachineHostPower): string {
  const label = acLabel(power);
  return label ? `Battery ${power.batteryPercent}% · ${label}` : `Battery ${power.batteryPercent}%`;
}

function isLowBattery(power: MachineHostPower): boolean {
  return power.batteryPercent < HOST_POWER_LOW_BATTERY_PERCENT && power.onAcPower !== true;
}

function fillIcon(percent: number) {
  if (percent >= FULL_BATTERY_PERCENT) return BatteryFull;
  if (percent >= MEDIUM_BATTERY_PERCENT) return BatteryMedium;
  return BatteryLow;
}

/** One machine's reading, or null while the daemon is offline, loading or silent. */
function useOnlineHostPower(machineId: string): MachineHostPower | null {
  const { isConnected } = useDaemonConnected(machineId);
  const power = useMachineHostPower(isConnected ? machineId : null);
  return isConnected ? (power ?? null) : null;
}

function PowerIcon({ power, low }: { power: MachineHostPower; low: boolean }) {
  const Icon = power.onAcPower === true ? Plug : fillIcon(power.batteryPercent);
  return (
    <Icon
      size={11}
      className={cn('shrink-0', low ? 'text-chatroom-status-error' : 'text-chatroom-text-muted')}
    />
  );
}

/** Compact chip: the right end of the mobile bottom bar status group. */
export function HostPowerChip({ machineId, className }: { machineId: string; className?: string }) {
  const power = useOnlineHostPower(machineId);
  if (!power) return null;
  const low = isLowBattery(power);
  return (
    <span
      data-testid="mobile-host-power-chip"
      title={powerSummary(power)}
      className={cn(
        'inline-flex shrink-0 items-center gap-0.5 font-mono text-[10px] tabular-nums',
        low ? 'text-chatroom-status-error' : 'text-chatroom-text-secondary',
        className
      )}
    >
      <PowerIcon power={power} low={low} />
      <span>{power.batteryPercent}%</span>
    </span>
  );
}

/** Detail line: the modal detail row and the desktop dropdown machine line. */
export function HostPowerDetail({
  machineId,
  className,
}: {
  machineId: string;
  className?: string;
}) {
  const power = useOnlineHostPower(machineId);
  if (!power) return null;
  const low = isLowBattery(power);
  const label = acLabel(power);
  return (
    <div
      data-testid="host-power-detail"
      title={powerSummary(power)}
      className={cn('flex shrink-0 items-center gap-1 text-[10px]', className)}
    >
      <PowerIcon power={power} low={low} />
      <span
        className={cn(
          'font-mono tabular-nums',
          low ? 'text-chatroom-status-error' : 'text-chatroom-text-secondary'
        )}
      >
        {power.batteryPercent}%
      </span>
      {label !== null && (
        <span className="uppercase tracking-wider text-chatroom-text-muted">{label}</span>
      )}
    </div>
  );
}
