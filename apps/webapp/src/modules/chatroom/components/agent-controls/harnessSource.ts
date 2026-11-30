/**
 * Which harnesses the agent controls offer for a chatroom.
 *
 * A breakout room runs the room image, so the room's contract is authoritative there: the room
 * offers every harness the image ships and never one the image lacks, whatever the host machine
 * reports. A main room keeps the host machine's report. This is the read-side twin of
 * `assert-agent-harness-available.ts` in the backend.
 *
 * `undefined` means the room context has not answered yet: the list is then empty rather than the
 * host's, so a room can never offer a host-only harness (which the room would refuse) while its
 * own contract is in flight.
 */
import type { AgentHarness, MachineInfo } from '../../types/machine';

/** `undefined` while the room context loads, `null` for a main room, else the room image's list. */
export type RoomHarnessContract = readonly AgentHarness[] | null | undefined;

/** The machines with their harness list replaced by the room image's inside a breakout room. */
export function withRoomHarnesses(
  machines: MachineInfo[],
  roomSupportedHarnesses: RoomHarnessContract
): MachineInfo[] {
  if (roomSupportedHarnesses === null) return machines;
  const roomHarnesses: AgentHarness[] =
    roomSupportedHarnesses === undefined ? [] : [...roomSupportedHarnesses];
  return machines.map((machine) => ({ ...machine, availableHarnesses: [...roomHarnesses] }));
}
