/**
 * One machine command claimed from the inbox, as the daemon receives it.
 *
 * These types mirror the Convex wire payload. `inbound/command-inbox/machine-command-inbox.ts`
 * holds the compile-time check that keeps the two shapes compatible.
 */
import type { AgentHarness } from './harness-shared-types.js';

/** Local machine actions a user can ask the daemon to run. */
export type ClaimedLocalAction =
  | 'open-vscode'
  | 'open-finder'
  | 'open-github-desktop'
  | 'open-cursor'
  | 'open-daemon-logs'
  | 'open-ai-gateway'
  | 'git-discard-file'
  | 'git-discard-all'
  | 'git-pull'
  | 'git-push'
  | 'git-sync'
  | 'reveal-in-finder';

/** Fields every claimed command carries. */
export interface ClaimedCommandEnvelope {
  commandId: string;
  machineId: string;
  deadline: number;
  timestamp: number;
  /** Present on a durable, room-wide team-switch stop barrier. */
  teamSwitchChatroomId?: string | undefined;
}

/** Command-specific fields, one variant per command type. */
export type ClaimedCommandPayload =
  | {
      type: 'agent.requestStart';
      requestId: string;
      chatroomId: string;
      role: string;
      agentHarness: AgentHarness;
      model: string;
      workingDir: string;
      reason: string;
      wantResume: boolean;
    }
  | {
      type: 'agent.restart';
      requestId: string;
      chatroomId: string;
      role: string;
      agentHarness: AgentHarness;
      model: string;
      workingDir: string;
      correlationId: string;
      wantResume: boolean;
    }
  | {
      type: 'agent.stop';
      chatroomId: string;
      role?: string | undefined;
      workspaceId?: string | undefined;
      workingDir?: string | undefined;
      finalizeChatroom?: boolean | undefined;
    }
  | {
      type: 'task_complete';
      chatroomId: string;
      role: string;
      taskId: string;
    }
  | {
      type: 'task_promote';
      chatroomId: string;
    }
  | {
      type: 'team_switch';
      chatroomId: string;
      entryPointRole: string;
    }
  | {
      type: 'agent_wake';
      chatroomId: string;
      workspaceId: string;
      workingDir: string;
      roles: string[];
    }
  | { type: 'daemon.ping' }
  | { type: 'daemon.gitRefresh'; workingDir: string }
  | { type: 'daemon.refreshCapabilities'; batchId?: string | undefined }
  | {
      type: 'daemon.localAction';
      chatroomId?: string | undefined;
      action: ClaimedLocalAction;
      workingDir: string;
      filePath?: string | undefined;
    }
  /** Retired: never enqueued, kept so rows written before the retirement still parse. */
  | { type: 'daemon.pickFolder'; requestId: string }
  | {
      type: 'daemon.gitClone';
      requestId: string;
      repoUrl: string;
      targetPath: string;
    }
  | { type: 'daemon.syncProjectRoots' }
  | { type: 'daemon.reportRepositoryLedger'; requestId: string; rescan: boolean }
  | { type: 'daemon.reportMachineBackups'; requestId: string }
  | { type: 'daemon.uploadMachineBackup'; requestId: string; filename: string }
  /** Retired breakout commands; rows written before the removal still validate. */
  | { type: 'daemon.breakoutEnsure'; breakoutChatroomId: string; generation: number }
  | {
      type: 'daemon.breakoutStop';
      breakoutChatroomId: string;
      generation: number;
      // Stored machine command value, mirrored from schema.ts; keep the literal.
      reason: 'retire' | 'parent_archived';
    };

/** One claimed machine command: the envelope plus one command payload variant. */
export type ClaimedMachineCommand = ClaimedCommandEnvelope & ClaimedCommandPayload;

/** One claimed `agent.stop` command. */
export type ClaimedStopCommand = Extract<ClaimedMachineCommand, { type: 'agent.stop' }>;

/** Start, restart, task completion, promotion, team switch, or wake payload delivered on the machine action stream. */
export type AgentStreamCommandPayload = Extract<
  ClaimedCommandPayload,
  {
    type:
      | 'agent.requestStart'
      | 'agent.restart'
      | 'task_complete'
      | 'task_promote'
      | 'team_switch'
      | 'agent_wake';
  }
>;

/** Event delivered to the command handler slot. */
export type CommandInboundEvent =
  | {
      type: 'command.received';
      commandId: string;
      claimedCommand: ClaimedMachineCommand;
    }
  | {
      /** A start, restart, or task completion delivered by the machine action stream, not a claim. */
      type: 'command.stream';
      commandId: string;
      machineId: string;
      deadline: number;
      timestamp: number;
      command: AgentStreamCommandPayload;
    }
  | { type: 'command-run.updated'; runId: string };
