import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HOST_POWER_LOW_BATTERY_PERCENT,
  HostPowerChip,
  HostPowerDetail,
} from './HostPowerIndicators';

const mockUseMachineHostPower = vi.fn();
const mockUseDaemonConnected = vi.fn();

vi.mock('@/hooks/useMachineHostPower', () => ({
  useMachineHostPower: (machineId: string | null) => mockUseMachineHostPower(machineId),
}));
vi.mock('@/hooks/useDaemonConnected', () => ({
  useDaemonConnected: (machineId: string | null) => mockUseDaemonConnected(machineId),
}));

function setReading(reading: { batteryPercent: number; onAcPower: boolean | null } | null) {
  mockUseMachineHostPower.mockReturnValue(reading);
}

beforeEach(() => {
  mockUseDaemonConnected.mockReset();
  mockUseDaemonConnected.mockReturnValue({ isConnected: true, isLoading: false });
  mockUseMachineHostPower.mockReset();
  mockUseMachineHostPower.mockReturnValue({ batteryPercent: 82, onAcPower: true });
});

describe('HostPowerChip', () => {
  it('renders the on-AC chip markup', () => {
    const { container } = render(<HostPowerChip machineId="m1" />);

    expect(container.firstElementChild).toMatchInlineSnapshot(`
      <span
        class="inline-flex shrink-0 items-center gap-0.5 font-mono text-[10px] tabular-nums text-chatroom-text-secondary"
        data-testid="mobile-host-power-chip"
        title="Battery 82% · On AC power"
      >
        <svg
          aria-hidden="true"
          class="lucide lucide-plug shrink-0 text-chatroom-text-muted"
          fill="none"
          height="11"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="2"
          viewBox="0 0 24 24"
          width="11"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M12 22v-5"
          />
          <path
            d="M9 8V2"
          />
          <path
            d="M15 8V2"
          />
          <path
            d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"
          />
        </svg>
        <span>
          82
          %
        </span>
      </span>
    `);
  });

  it.each([0, 19, 20, 39])('uses the low battery glyph at %i percent', (batteryPercent) => {
    setReading({ batteryPercent, onAcPower: false });
    const { container } = render(<HostPowerChip machineId="m1" />);

    expect(container.querySelector('svg')).toHaveClass('lucide-battery-low');
  });

  it.each([40, 79])('uses the medium battery glyph at %i percent', (batteryPercent) => {
    setReading({ batteryPercent, onAcPower: null });
    const { container } = render(<HostPowerChip machineId="m1" />);

    expect(container.querySelector('svg')).toHaveClass('lucide-battery-medium');
  });

  it.each([80, 100])('uses the full battery glyph at %i percent', (batteryPercent) => {
    setReading({ batteryPercent, onAcPower: false });
    const { container } = render(<HostPowerChip machineId="m1" />);

    expect(container.querySelector('svg')).toHaveClass('lucide-battery-full');
  });

  it('uses the plug glyph on AC power and never a bolt glyph', () => {
    setReading({ batteryPercent: 50, onAcPower: true });
    const { container } = render(<HostPowerChip machineId="m1" />);

    expect(container.querySelector('svg')).toHaveClass('lucide-plug');
    expect(
      container.querySelector('.lucide-battery-charging, .lucide-zap, .lucide-plug-zap')
    ).toBeNull();
  });

  it('uses the battery glyph with no AC label when onAcPower is null', () => {
    setReading({ batteryPercent: 82, onAcPower: null });
    const { container } = render(<HostPowerChip machineId="m1" />);

    expect(container.querySelector('svg')).toHaveClass('lucide-battery-full');
    expect(screen.getByTestId('mobile-host-power-chip')).toHaveAttribute('title', 'Battery 82%');
  });

  it('writes the on-battery title when onAcPower is false', () => {
    setReading({ batteryPercent: 82, onAcPower: false });
    render(<HostPowerChip machineId="m1" />);

    expect(screen.getByTestId('mobile-host-power-chip')).toHaveAttribute(
      'title',
      'Battery 82% · On battery'
    );
  });

  it('applies the error tone below the low-battery threshold on battery', () => {
    setReading({ batteryPercent: HOST_POWER_LOW_BATTERY_PERCENT - 1, onAcPower: false });
    const { container } = render(<HostPowerChip machineId="m1" />);

    expect(screen.getByTestId('mobile-host-power-chip')).toHaveClass('text-chatroom-status-error');
    expect(container.querySelector('svg')).toHaveClass('text-chatroom-status-error');
  });

  it('does not apply the error tone at the low-battery threshold on battery', () => {
    setReading({ batteryPercent: HOST_POWER_LOW_BATTERY_PERCENT, onAcPower: false });
    const { container } = render(<HostPowerChip machineId="m1" />);

    expect(screen.getByTestId('mobile-host-power-chip')).not.toHaveClass(
      'text-chatroom-status-error'
    );
    expect(container.querySelector('svg')).not.toHaveClass('text-chatroom-status-error');
  });

  it('does not apply the error tone below the low-battery threshold on AC power', () => {
    setReading({ batteryPercent: 14, onAcPower: true });
    const { container } = render(<HostPowerChip machineId="m1" />);

    expect(screen.getByTestId('mobile-host-power-chip')).not.toHaveClass(
      'text-chatroom-status-error'
    );
    expect(container.querySelector('svg')).not.toHaveClass('text-chatroom-status-error');
  });

  it('renders nothing for a null reading', () => {
    setReading(null);
    const { container } = render(<HostPowerChip machineId="m1" />);

    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing for an undefined (loading) reading', () => {
    setReading(undefined as unknown as null);
    const { container } = render(<HostPowerChip machineId="m1" />);

    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing and skips the query while the daemon is offline', () => {
    mockUseDaemonConnected.mockReturnValue({ isConnected: false, isLoading: false });
    const { container } = render(<HostPowerChip machineId="m1" />);

    expect(container).toBeEmptyDOMElement();
    expect(mockUseMachineHostPower).toHaveBeenCalledWith(null);
  });

  it('queries the machine reading while the daemon is connected', () => {
    render(<HostPowerChip machineId="m1" />);

    expect(mockUseDaemonConnected).toHaveBeenCalledWith('m1');
    expect(mockUseMachineHostPower).toHaveBeenCalledWith('m1');
  });

  it('keeps a caller className after the base classes', () => {
    const { container } = render(<HostPowerChip machineId="m1" className="ml-auto" />);

    expect(container.firstElementChild).toHaveClass('ml-auto', 'shrink-0', 'inline-flex');
  });
});

describe('HostPowerDetail', () => {
  it('renders the on-AC detail markup', () => {
    const { container } = render(<HostPowerDetail machineId="m1" className="px-3 pb-2.5" />);

    expect(container.firstElementChild).toMatchInlineSnapshot(`
      <div
        class="flex shrink-0 items-center gap-1 text-[10px] px-3 pb-2.5"
        data-testid="host-power-detail"
        title="Battery 82% · On AC power"
      >
        <svg
          aria-hidden="true"
          class="lucide lucide-plug shrink-0 text-chatroom-text-muted"
          fill="none"
          height="11"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="2"
          viewBox="0 0 24 24"
          width="11"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M12 22v-5"
          />
          <path
            d="M9 8V2"
          />
          <path
            d="M15 8V2"
          />
          <path
            d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"
          />
        </svg>
        <span
          class="font-mono tabular-nums text-chatroom-text-secondary"
        >
          82
          %
        </span>
        <span
          class="uppercase tracking-wider text-chatroom-text-muted"
        >
          On AC power
        </span>
      </div>
    `);
  });

  it('reads On AC power, On battery, and no label for a null AC state', () => {
    setReading({ batteryPercent: 64, onAcPower: true });
    const { unmount } = render(<HostPowerDetail machineId="m1" />);
    expect(screen.getByTestId('host-power-detail')).toHaveTextContent('On AC power');
    unmount();

    setReading({ batteryPercent: 64, onAcPower: false });
    const second = render(<HostPowerDetail machineId="m1" />);
    expect(screen.getByTestId('host-power-detail')).toHaveTextContent('On battery');
    second.unmount();

    setReading({ batteryPercent: 64, onAcPower: null });
    render(<HostPowerDetail machineId="m1" />);
    const detail = screen.getByTestId('host-power-detail');
    expect(detail).toHaveTextContent('64%');
    expect(detail).not.toHaveTextContent('On AC power');
    expect(detail).not.toHaveTextContent('On battery');
    expect(detail).toHaveAttribute('title', 'Battery 64%');
  });

  it('uses the medium glyph at 64 percent without a plug or bolt', () => {
    setReading({ batteryPercent: 64, onAcPower: false });
    const { container } = render(<HostPowerDetail machineId="m1" />);

    expect(container.querySelector('svg')).toHaveClass('lucide-battery-medium');
    expect(
      container.querySelector('.lucide-battery-charging, .lucide-zap, .lucide-plug-zap')
    ).toBeNull();
  });

  it('applies the error tone to the icon and the number below 20 percent on battery', () => {
    setReading({ batteryPercent: 14, onAcPower: false });
    const { container } = render(<HostPowerDetail machineId="m1" />);

    const detail = screen.getByTestId('host-power-detail');
    expect(detail).toHaveAttribute('title', 'Battery 14% · On battery');
    expect(container.querySelector('svg')).toHaveClass('text-chatroom-status-error');
    expect(screen.getByText('14%')).toHaveClass('text-chatroom-status-error');
  });

  it('keeps the normal tone below 20 percent on AC power', () => {
    setReading({ batteryPercent: 14, onAcPower: true });
    const { container } = render(<HostPowerDetail machineId="m1" />);

    expect(container.querySelector('svg')).not.toHaveClass('text-chatroom-status-error');
    expect(screen.getByText('14%')).not.toHaveClass('text-chatroom-status-error');
  });

  it('renders nothing for a null or undefined reading', () => {
    setReading(null);
    const { container, unmount } = render(<HostPowerDetail machineId="m1" />);
    expect(container).toBeEmptyDOMElement();
    unmount();

    setReading(undefined as unknown as null);
    const second = render(<HostPowerDetail machineId="m1" />);
    expect(second.container).toBeEmptyDOMElement();
  });

  it('renders nothing and skips the query while the daemon is offline', () => {
    mockUseDaemonConnected.mockReturnValue({ isConnected: false, isLoading: false });
    const { container } = render(<HostPowerDetail machineId="m1" />);

    expect(container).toBeEmptyDOMElement();
    expect(mockUseMachineHostPower).toHaveBeenCalledWith(null);
  });

  it('never repeats the machine name', () => {
    render(<HostPowerDetail machineId="m1" />);

    expect(screen.getByTestId('host-power-detail')).not.toHaveTextContent('host');
  });
});
