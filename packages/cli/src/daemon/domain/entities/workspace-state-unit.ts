/**
 * Workspace-state unit entities: one snapshot of a workspace fact that the daemon
 * sends to Convex. The durable wire schema in
 * `infrastructure/outbox/workspace-state-outbox-schema.ts` parses these shapes.
 */

export interface WorkspaceStateDiffStat {
  filesChanged: number;
  insertions: number;
  deletions: number;
}

export interface WorkspaceStateCheckRun {
  name: string;
  status: string;
  conclusion: string | null;
}

export interface WorkspaceStateHeadCommitStatus {
  state: string;
  checkRuns: WorkspaceStateCheckRun[];
  totalCount: number;
}

export interface WorkspaceStateCommit {
  sha: string;
  shortSha: string;
  message: string;
  /** Omitted rather than set to `undefined`. */
  body?: string;
  author: string;
  date: string;
}

export interface WorkspaceStateSubWorkspace {
  type: string;
  path: string;
  name: string;
}

export type WorkspaceStateCommandSource = 'package.json' | 'turbo.json' | 'deno.json' | 'Makefile';

export interface WorkspaceStateCommand {
  name: string;
  script: string;
  source: WorkspaceStateCommandSource;
  subWorkspace?: WorkspaceStateSubWorkspace;
}

export interface WorkspaceStateRemote {
  name: string;
  url: string;
}

export interface WorkspaceStatePullRequest {
  prNumber: number;
  title: string;
  url: string;
  headRefName: string;
  state: string;
}

/** One workspace-state unit. The `kind` field selects the payload variant. */
export type WorkspaceStateUnit =
  | { kind: 'head'; status: 'available'; branch: string; defaultBranch?: string }
  | { kind: 'head'; status: 'not_found' }
  | { kind: 'head'; status: 'error'; errorMessage: string }
  | { kind: 'worktree'; isDirty: boolean; diffStat: WorkspaceStateDiffStat }
  | { kind: 'upstream'; commitsAhead: number; commitsBehind: number }
  | { kind: 'remotes'; remotes: WorkspaceStateRemote[] }
  | { kind: 'pullRequests'; openPullRequests: WorkspaceStatePullRequest[] }
  | { kind: 'checks'; headCommitStatus: WorkspaceStateHeadCommitStatus | null }
  | { kind: 'recentCommits'; commits: WorkspaceStateCommit[]; hasMoreCommits: boolean }
  | { kind: 'commands'; commands: WorkspaceStateCommand[] };

export type WorkspaceStateKind = WorkspaceStateUnit['kind'];
