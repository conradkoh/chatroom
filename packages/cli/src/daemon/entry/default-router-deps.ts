import { createAgenticQueryRouterDeps } from './bridge/agentic-query-bridge.js';
import { createCommandRouterDeps } from './bridge/command-bridge.js';
import { createFileRouterDeps } from './bridge/file-bridge.js';
import { createWorkspaceGitRouterDeps } from './bridge/workspace-git-bridge.js';
import type { EventRouterDeps } from './event-router.js';
import type { CommandInboundEvent } from '../domain/entities/claimed-machine-command.js';
import { createInboundHandlerSlot, type InboundHandlerSlot } from '../inbound/handler-slot.js';

export function createDefaultEventRouterDeps(
  commandHandlerSlot: InboundHandlerSlot<CommandInboundEvent> = createInboundHandlerSlot<CommandInboundEvent>()
): EventRouterDeps {
  return {
    command: createCommandRouterDeps(commandHandlerSlot),
    workspaceGit: createWorkspaceGitRouterDeps(),
    file: createFileRouterDeps(),
    agenticQuery: createAgenticQueryRouterDeps(),
  };
}
