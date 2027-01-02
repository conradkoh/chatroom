import { v } from 'convex/values';

import { agentHarnessValidator } from './agent';
import {
  AGENT_REQUEST_DEADLINE_MS,
  MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS,
  MACHINE_COMMAND_LOCAL_ACTION_TTL_MS,
} from '../../../config/reliability';

const localActionValidator = v.union(
  ...(
    [
      'open-vscode',
      'open-finder',
      'open-github-desktop',
      'open-cursor',
      'open-daemon-logs',
      'open-ai-gateway',
      'git-discard-file',
      'git-discard-all',
      'git-pull',
      'git-push',
      'git-sync',
      'reveal-in-finder',
    ] as const
  ).map(v.literal)
);
export const machineCommandPayloadValidator = v.union(
  v.object({
    type: v.literal('agent.requestStart'),
    requestId: v.string(),
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    agentHarness: agentHarnessValidator,
    model: v.string(),
    workingDir: v.string(),
    reason: v.string(),
    wantResume: v.boolean(),
  }),
  v.object({
    type: v.literal('agent.restart'),
    requestId: v.string(),
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    agentHarness: agentHarnessValidator,
    model: v.string(),
    workingDir: v.string(),
    correlationId: v.string(),
    wantResume: v.boolean(),
  }),
  v.object({
    type: v.literal('agent.stop'),
    chatroomId: v.id('chatroom_rooms'),
    role: v.optional(v.string()),
    workspaceId: v.optional(v.id('chatroom_workspaces')),
    workingDir: v.optional(v.string()),
    finalizeChatroom: v.optional(v.boolean()),
  }),
  /** Completes one task the daemon owns and projects its `completed` status. */
  v.object({
    type: v.literal('task_complete'),
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    taskId: v.id('chatroom_tasks'),
  }),
  /** Promotes the oldest queued message in one room to a pending task. */
  v.object({
    type: v.literal('task_promote'),
    chatroomId: v.id('chatroom_rooms'),
  }),
  /** Reassigns one machine's in-flight tasks to the new team entry point. */
  v.object({
    type: v.literal('team_switch'),
    chatroomId: v.id('chatroom_rooms'),
    entryPointRole: v.string(),
  }),
  /** Wakes the configured roles of one room on the routing machine. */
  v.object({
    type: v.literal('agent_wake'),
    chatroomId: v.id('chatroom_rooms'),
    workspaceId: v.id('chatroom_workspaces'),
    workingDir: v.string(),
    roles: v.array(v.string()),
  }),
  v.object({ type: v.literal('daemon.ping') }),
  v.object({ type: v.literal('daemon.gitRefresh'), workingDir: v.string() }),
  v.object({
    type: v.literal('daemon.refreshCapabilities'),
    batchId: v.optional(v.id('chatroom_capabilities_refresh_batches')),
  }),
  v.object({
    type: v.literal('daemon.localAction'),
    chatroomId: v.optional(v.string()),
    action: localActionValidator,
    workingDir: v.string(),
    filePath: v.optional(v.string()),
  }),
  v.object({
    /**
     * @deprecated Retired: never enqueued. Kept so inbox rows written before this release still
     * validate; remove with the folderPickerRequests table drop.
     */
    type: v.literal('daemon.pickFolder'),
    requestId: v.id('chatroom_folderPickerRequests'),
  }),
  v.object({
    type: v.literal('daemon.gitClone'),
    requestId: v.id('chatroom_gitCloneRequests'),
    repoUrl: v.string(),
    targetPath: v.string(),
  }),
  v.object({ type: v.literal('daemon.syncProjectRoots') }),
  v.object({
    type: v.literal('daemon.reportRepositoryLedger'),
    requestId: v.id('chatroom_repositoryLedgerRequests'),
    rescan: v.boolean(),
  }),
  v.object({
    type: v.literal('daemon.reportMachineBackups'),
    requestId: v.id('chatroom_machineBackupRequests'),
  }),
  v.object({
    type: v.literal('daemon.uploadMachineBackup'),
    requestId: v.id('chatroom_machineBackupRequests'),
    filename: v.string(),
  })
);
export type MachineCommandPayload = typeof machineCommandPayloadValidator.type;
export type MachineCommandType = MachineCommandPayload['type'];

/** Machine commands delivered on the shared per-machine action stream. */
export type ActionStreamMachineCommand = Extract<
  MachineCommandPayload,
  {
    type:
      | 'agent.requestStart'
      | 'agent.restart'
      | 'agent.stop'
      | 'task_complete'
      | 'task_promote'
      | 'team_switch'
      | 'agent_wake';
  }
>;

/**
 * True for the command kinds that carry a stream position. Start, restart,
 * stop, task completion, promotion, team switch, and wake arrive as stream
 * entries; every other command stays on the legacy claim path.
 */
export function isActionStreamCommand(
  command: MachineCommandPayload
): command is ActionStreamMachineCommand {
  return (
    command.type === 'agent.requestStart' ||
    command.type === 'agent.restart' ||
    command.type === 'agent.stop' ||
    command.type === 'task_complete' ||
    command.type === 'task_promote' ||
    command.type === 'team_switch' ||
    command.type === 'agent_wake'
  );
}
export const MACHINE_COMMAND_TTL_MS: Record<MachineCommandType, number> = {
  'agent.requestStart': AGENT_REQUEST_DEADLINE_MS,
  'agent.restart': AGENT_REQUEST_DEADLINE_MS,
  'agent.stop': AGENT_REQUEST_DEADLINE_MS,
  task_complete: AGENT_REQUEST_DEADLINE_MS,
  task_promote: AGENT_REQUEST_DEADLINE_MS,
  team_switch: AGENT_REQUEST_DEADLINE_MS,
  agent_wake: AGENT_REQUEST_DEADLINE_MS,
  'daemon.ping': MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS,
  'daemon.gitRefresh': MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS,
  'daemon.refreshCapabilities': MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS,
  'daemon.localAction': MACHINE_COMMAND_LOCAL_ACTION_TTL_MS,
  'daemon.pickFolder': MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS,
  // Delivery window (5 min) for the command. Clone runtime is not bounded by this TTL.
  'daemon.gitClone': MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS,
  'daemon.syncProjectRoots': MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS,
  'daemon.reportRepositoryLedger': MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS,
  // Delivery window only; the upload runtime is bounded by the request row's preparing timeout.
  'daemon.reportMachineBackups': MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS,
  'daemon.uploadMachineBackup': MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS,
};
