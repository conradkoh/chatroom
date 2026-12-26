import { Context, Layer } from 'effect';

import type {
  HandoffGatewayOps,
  TaskReadGatewayOps,
} from '../../infrastructure/cli-gateway/contract.js';

export class CliGatewayService extends Context.Service<CliGatewayService, HandoffGatewayOps>()(
  'CliGatewayService'
) {}

export const CliGatewayServiceLive = (gateway: HandoffGatewayOps): Layer.Layer<CliGatewayService> =>
  Layer.succeed(CliGatewayService, {
    handoff: (args) => gateway.handoff(args),
  });

export class TaskReadGatewayService extends Context.Service<
  TaskReadGatewayService,
  TaskReadGatewayOps
>()('TaskReadGatewayService') {}

export const TaskReadGatewayServiceLive = (
  gateway: TaskReadGatewayOps
): Layer.Layer<TaskReadGatewayService> =>
  Layer.succeed(TaskReadGatewayService, {
    taskRead: (args) => gateway.taskRead(args),
  });
