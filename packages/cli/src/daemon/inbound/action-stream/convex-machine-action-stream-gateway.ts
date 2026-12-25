import { api } from '../../../api.js';
import {
  mapMachineActionStreamAck,
  mapMachineActionStreamHead,
  mapMachineActionStreamPage,
} from '../../../infrastructure/mappers/map-machine-action-stream.js';
import type { MachineActionStreamGateway } from '../../domain/entities/machine-action-stream-ports.js';
import type {
  MachineActionStreamAck,
  MachineActionStreamEntry,
  MachineActionStreamHead,
  MachineActionStreamPage,
} from '../../domain/entities/machine-action-stream.js';

/** Transport-agnostic Convex handle; matches how the stream consumer is tested. */
type Backend = {
  query: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
  mutation: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
};

/** Convex adapter for `api.daemon.machineActionStream`. */
export function createConvexMachineActionStreamGateway(
  backend: Backend,
  sessionId: string,
  machineId: string
): MachineActionStreamGateway<MachineActionStreamEntry> {
  return {
    getHead: async (): Promise<MachineActionStreamHead> =>
      mapMachineActionStreamHead(
        await backend.query(api.daemon.machineActionStream.getHead, { sessionId, machineId })
      ),
    listAfterSeq: async (
      afterSeq,
      limit
    ): Promise<MachineActionStreamPage<MachineActionStreamEntry>> =>
      mapMachineActionStreamPage(
        await backend.query(api.daemon.machineActionStream.listAfterSeq, {
          sessionId,
          machineId,
          afterSeq,
          limit,
        })
      ),
    acknowledge: async (streamId, appliedSeq): Promise<MachineActionStreamAck> =>
      mapMachineActionStreamAck(
        await backend.mutation(api.daemon.machineActionStream.acknowledge, {
          sessionId,
          machineId,
          streamId,
          appliedSeq,
        })
      ),
  };
}
