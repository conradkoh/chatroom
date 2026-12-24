import { Migrations, type MigrationFunctionReference } from '@convex-dev/migrations';

import { components, internal } from './_generated/api';
import type { DataModel, Doc } from './_generated/dataModel';
import { query, type MutationCtx } from './_generated/server';
import { retireEnhancedScalarMode, retireEnhancedTaskEnvelope } from './lib/enhancedModeRetirement';
import {
  compactFileTreeDeltaOperation,
  expandFileTreeDeltaOperations,
  isVerboseFileTreeDeltaOp,
} from './lib/fileTreeDeltaOps';
import {
  isRetiredCliHarness,
  withoutRetiredHarnessNames,
  withoutRetiredHarnesses,
} from './lib/retiredHarnesses';
import { persistedTaskRequestsNewSession } from './lib/taskEnvelope';
import {
  isLegacyMachineFavoriteScopeKey,
  normalizeMachineFavoriteScopeKey,
} from './utils/machineFavoriteScopeKey';
import type { AgentHarness } from '../src/domain/entities/agent';
import {
  EPHEMERAL_DELETE_HOST_LOST,
  EPHEMERAL_DELETE_HOST_OFFLINE,
} from '../src/domain/entities/chatroom';
import { startsPage } from '../src/domain/entities/conversation-page';
import { migrateFavoriteModelForHarness } from '../src/domain/entities/harness/model-provider';
import { getTeamStructure } from '../src/domain/entities/team-presets';
import { isActiveWorkspace } from '../src/domain/entities/workspace';
import { getLastSentLaunchRequestForRole } from '../src/domain/usecase/agent/get-last-sent-launch-request';
import { getRolePlacement } from '../src/domain/usecase/agent/get-role-placement';
import { recordRolePlacement } from '../src/domain/usecase/agent/record-role-placement';
import { requeueEphemeralCleanup } from '../src/domain/usecase/chatroom/delete-ephemeral-chatroom';
import { syncDocumentHeader } from '../src/domain/usecase/document/document-header';
import { startMachineDeletion } from '../src/domain/usecase/machine/delete-machine';
import {
  upsertMessageReadModel,
  ensureMessageReadModelState,
} from '../src/domain/usecase/message/message-read-model';
import { syncActiveTaskHeader } from '../src/domain/usecase/task/active-task-header';
import { syncTaskDeliveryFailure } from '../src/domain/usecase/task/task-delivery-failure-projection';
import {
  getActiveTeamStructure,
  inheritedTeamRoomFields,
  resolveInheritedTeamAssignment,
  upsertActiveTeamStructure,
} from '../src/domain/usecase/team/active-team-structure';
import { rebuildObservedWorkspaceView } from '../src/domain/usecase/workspace/project-observed-workspace-view';

type FavoriteEntry = Doc<'chatroom_machineConfigFavorites'>['favorites'][number];
type HarnessModelFavorite = { agentHarness: AgentHarness; model: string };

export const migrations = new Migrations<DataModel>(components.migrations);

/**
 * Convex migrations use explicit `undefined` values to delete legacy fields.
 * Keep that deletion contract at this API boundary while the application uses
 * exact optional property types everywhere else.
 */
function migrationPatch<T>(patch: Record<string, unknown>): Partial<T> {
  return patch as unknown as Partial<T>;
}

/**
 * General-purpose runner to execute any migration by name.
 * Usage: npx convex run migrations:run '{"fn": "migrations:myMigration"}'
 */
export const run = migrations.runner();

// ========================================
// Migration Definitions
// ========================================

// --- Session & User Migrations ---

/**
 * Migration: Remove deprecated session expiration fields.
 * Sets `expiresAt` and `expiresAtLabel` to undefined on all sessions.
 */
export const unsetSessionExpiration = migrations.define({
  table: 'sessions',
  migrateOne: async (_ctx, session) => {
    if (session.expiresAt !== undefined || session.expiresAtLabel !== undefined) {
      return migrationPatch<Doc<'sessions'>>({
        expiresAt: undefined,
        expiresAtLabel: undefined,
      });
    }
  },
});

/**
 * Migration: Remove the deprecated CLI session expiration field.
 * CLI sessions are non-expiring and remain valid until explicitly revoked.
 */
export const unsetCliSessionExpiration = migrations.define({
  table: 'cliSessions',
  migrateOne: async (_ctx, cliSession) => {
    if (cliSession.expiresAt !== undefined) {
      return migrationPatch<Doc<'cliSessions'>>({ expiresAt: undefined });
    }
  },
});

/**
 * Migration: Remove the obsolete connectivity flag from chatroom_machines.
 * Connectivity is maintained in the thin machine status/liveness tables.
 */
export const unsetMachineDaemonConnected = migrations.define({
  table: 'chatroom_machines',
  migrateOne: async (_ctx, machine) => {
    if ((machine as Record<string, unknown>).daemonConnected !== undefined) {
      return migrationPatch<Doc<'chatroom_machines'>>({ daemonConnected: undefined });
    }
  },
});

/**
 * Migration: Remove dead capability and liveness fields from chatroom_machines.
 * Capabilities are read from chatroom_machineCapabilities and liveness from the
 * machine status/liveness tables. The stale values on this document are re-sent on
 * every read of the machine document, so they are removed here.
 */
export const unsetMachineLegacyCapabilityFields = migrations.define({
  table: 'chatroom_machines',
  // Legacy rows are large (~148 KB each); the library default of 100 rows would
  // read ~15 MB in one mutation, close to Convex's 16 MiB per-mutation read limit.
  batchSize: 10,
  migrateOne: async (_ctx, machine) => {
    const legacy = machine as Record<string, unknown>;
    if (
      legacy.availableModels !== undefined ||
      legacy.availableHarnesses !== undefined ||
      legacy.harnessVersions !== undefined ||
      legacy.lastSeenAt !== undefined
    ) {
      return migrationPatch<Doc<'chatroom_machines'>>({
        availableModels: undefined,
        availableHarnesses: undefined,
        harnessVersions: undefined,
        lastSeenAt: undefined,
      });
    }
  },
});

/**
 * Migration: Move the machine model catalog off the capabilities row.
 *
 * Copies `chatroom_machineCapabilities.availableModels` into
 * `chatroom_machineAvailableModels` and unsets the old field in the same mutation,
 * so the data is never dropped. An existing row in the new table wins (the new
 * table is fresher); this migration never overwrites it.
 */
export const migrateMachineAvailableModelsToTable = migrations.define({
  table: 'chatroom_machineCapabilities',
  batchSize: 5, // ~265 KB read + write per row
  migrateOne: async (ctx, row) => {
    if (row.availableModels === undefined) return;
    const existing = await ctx.db
      .query('chatroom_machineAvailableModels')
      .withIndex('by_machineId', (q) => q.eq('machineId', row.machineId))
      .first();
    if (!existing) {
      await ctx.db.insert('chatroom_machineAvailableModels', {
        machineId: row.machineId,
        availableModels: row.availableModels,
        updatedAt: row.updatedAt ?? Date.now(),
      });
    } // else: the new table is fresher. Never overwrite it.
    return migrationPatch<Doc<'chatroom_machineCapabilities'>>({ availableModels: undefined });
  },
});

/**
 * Migration: split the machine model catalogue into one row per harness.
 *
 * Copy each old row to per-harness rows, then delete it in the same mutation.
 * Existing per-harness rows win because a newer writer may have created them.
 */
export const migrateMachineAvailableModelsToHarnessRows = migrations.define({
  table: 'chatroom_machineAvailableModels',
  batchSize: 5, // ~265 KB read + write per row
  migrateOne: async (ctx, row) => {
    const existing = await ctx.db
      .query('chatroom_machineHarnessModels')
      .withIndex('by_machine_harness', (q) => q.eq('machineId', row.machineId))
      .first();
    if (!existing) {
      for (const [agentHarness, models] of Object.entries(row.availableModels)) {
        await ctx.db.insert('chatroom_machineHarnessModels', {
          machineId: row.machineId,
          agentHarness,
          models,
          updatedAt: row.updatedAt,
        });
      }
    }
    await ctx.db.delete('chatroom_machineAvailableModels', row._id);
  },
});

/**
 * Migration: Backfill the slim active task header projection.
 *
 * Seeds `chatroom_activeTaskHeaders` from current task truth. Idempotent:
 * `syncActiveTaskHeader` inserts, patches, or deletes per task, so re-running also
 * removes rows for tasks that are no longer active or assigned.
 */
export const backfillActiveTaskHeaders = migrations.define({
  table: 'chatroom_tasks',
  batchSize: 25, // full docs with content are read
  migrateOne: async (ctx, task) => {
    await syncActiveTaskHeader(ctx, task);
  },
});

/**
 * Migration: Backfill the slim document list header projection.
 *
 * Seeds `chatroom_documentHeaders` from `chatroom_artifacts`. Idempotent:
 * `syncDocumentHeader` inserts, patches, or deletes per artifact, so re-running also
 * removes a header whose artifact is no longer the latest version.
 */
export const backfillDocumentHeaders = migrations.define({
  table: 'chatroom_artifacts',
  batchSize: 10, // full rows with content (up to 1 MiB each) are read
  migrateOne: async (ctx, artifact) => {
    await syncDocumentHeader(ctx, artifact);
  },
});

/**
 * Migration: Backfill the slim delivery-failure projection.
 *
 * Seeds `chatroom_taskDeliveryFailures` from `chatroom_tasks.deliveryFailure`. Idempotent:
 * `syncTaskDeliveryFailure` inserts, patches, or deletes per task, so re-running also
 * removes rows for tasks that no longer carry a failure.
 */
export const backfillTaskDeliveryFailures = migrations.define({
  table: 'chatroom_tasks',
  batchSize: 25, // full docs with content are read
  migrateOne: async (ctx, task) => {
    await syncTaskDeliveryFailure(ctx, task._id, task.deliveryFailure);
  },
});

/**
 * Migration: Remove daemon connectivity from the agent/role read model.
 * Connectivity is a machine-level UI concern, not role projection state.
 */
export const unsetAgentRoleDaemonConnected = migrations.define({
  table: 'chatroom_agentRoleStatusReadModel',
  migrateOne: async (_ctx, row) => {
    if ((row as Record<string, unknown>).daemonConnected !== undefined) {
      return migrationPatch<Doc<'chatroom_agentRoleStatusReadModel'>>({
        daemonConnected: undefined,
      });
    }
  },
});

/** Remove the redundant connectivity flag from the thin liveness read model. */
export const unsetMachineLivenessDaemonConnected = migrations.define({
  table: 'chatroom_machineLiveness',
  migrateOne: async (_ctx, row) => {
    if ((row as Record<string, unknown>).daemonConnected !== undefined) {
      return migrationPatch<Doc<'chatroom_machineLiveness'>>({ daemonConnected: undefined });
    }
  },
});

/**
 * Migration: Set default access level for users.
 * Sets `accessLevel` to 'user' for all users where it is undefined.
 */
export const setUserAccessLevelDefault = migrations.define({
  table: 'users',
  migrateOne: async (_ctx, user) => {
    if (user.accessLevel === undefined) {
      return {
        accessLevel: 'user' as const,
      };
    }
  },
});

// --- Last-at projections ---
// Compatibility phase: the legacy parent fields remain optional schema
// validators and retained stored values are migration inputs only. Runtime
// callers use the projection tables. Keep these validators/values until all
// environments have completed the registered backfills; a later release may
// then remove the fields after that rollout gate.
// Each backfill only advances its projection row and never patches a legacy
// field. Safe to rerun: an existing newer projection value is preserved
// (Math.max semantics). Once all environments have run these, they become
// no-ops.

/** Historical stored shape of cliSessions before lastUsedAt removal. */
type LegacyCliSessionTimestamp = { lastUsedAt?: number };
/** Historical stored shape of sessions before lastActivityAt removal. */
type LegacySessionTimestamp = { lastActivityAt?: number };

/**
 * Backfill chatroom_cliSessionLastUsedAt from the historical
 * cliSessions.lastUsedAt stored value. Rows without the historical field
 * are skipped.
 * Idempotent: only advances the projection when the source value is newer.
 */
export const backfillCliSessionLastUsedAt = migrations.define({
  table: 'cliSessions',
  migrateOne: async (ctx, cliSession) => {
    const timestamp = (cliSession as typeof cliSession & LegacyCliSessionTimestamp).lastUsedAt;
    if (timestamp === undefined) return;
    const existing = await ctx.db
      .query('chatroom_cliSessionLastUsedAt')
      .withIndex('by_cliSessionId', (q) => q.eq('cliSessionId', cliSession._id))
      .first();
    if (!existing) {
      await ctx.db.insert('chatroom_cliSessionLastUsedAt', {
        cliSessionId: cliSession._id,
        lastUsedAt: timestamp,
      });
    } else if (timestamp > existing.lastUsedAt) {
      await ctx.db.patch('chatroom_cliSessionLastUsedAt', existing._id, {
        lastUsedAt: timestamp,
      });
    }
  },
});

/**
 * Backfill chatroom_sessionLastActivityAt from the historical
 * sessions.lastActivityAt stored value.
 * Sessions without the historical field produce no projection row.
 * Idempotent: only advances the projection when the source value is newer.
 */
export const backfillSessionLastActivityAt = migrations.define({
  table: 'sessions',
  migrateOne: async (ctx, session) => {
    const timestamp = (session as typeof session & LegacySessionTimestamp).lastActivityAt;
    if (timestamp === undefined) return;
    const existing = await ctx.db
      .query('chatroom_sessionLastActivityAt')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', session._id))
      .first();
    if (!existing) {
      await ctx.db.insert('chatroom_sessionLastActivityAt', {
        sessionId: session._id,
        lastActivityAt: timestamp,
      });
    } else if (timestamp > existing.lastActivityAt) {
      await ctx.db.patch('chatroom_sessionLastActivityAt', existing._id, {
        lastActivityAt: timestamp,
      });
    }
  },
});

/**
 * Migration: Strip stale fields from chatroom_participants.
 * Removes status, desired-state, lifecycle, and token-activity mirrors from
 * participants. Agent lifecycle status is daemon-owned and projected through
 * chatroom_agentRoleStatusReadModel.
 * Idempotent: documents without stale fields are skipped.
 */
export const stripParticipantStaleFields = migrations.define({
  table: 'chatroom_participants',
  migrateOne: async (_ctx, participant) => {
    const STALE_FIELDS = [
      'status',
      'readyUntil',
      'activeUntil',
      'cleanupDeadline',
      'statusReason',
      'desiredStatus',
      'pendingCommand',
      'lastInFlightTaskId',
      'lastSeenTokenAt',
      'lastStatus',
      'lastDesiredState',
    ] as const;

    const doc = participant as Record<string, unknown>;
    const staleFieldsPresent = STALE_FIELDS.filter((f) => f in doc);
    if (staleFieldsPresent.length === 0) return;
    return Object.fromEntries(staleFieldsPresent.map((f) => [f, undefined]));
  },
});

/**
 * Migration: Delete pre-refactor chatroom_messageQueue documents with legacy taskId field.
 * Old documents have taskId but lack queuePosition, making them impossible to promote.
 * Idempotent: documents without taskId are skipped.
 */
export const deleteLegacyMessageQueueDocuments = migrations.define({
  table: 'chatroom_messageQueue',
  migrateOne: async (ctx, msg) => {
    const raw = msg as Record<string, unknown>;
    if (raw.taskId !== undefined) {
      await ctx.db.delete('chatroom_messageQueue', msg._id);
    }
  },
});

/**
 * Migration: Update chatroom_tasks with legacy "queued" status to "pending".
 * The "queued" status was removed in the message queue staging table refactor.
 * Idempotent: only patches documents with status="queued".
 */
export const migrateQueuedTasks = migrations.define({
  table: 'chatroom_tasks',
  migrateOne: async (_ctx, task) => {
    const raw = task as Record<string, unknown>;
    if (raw.status === 'queued') {
      return { status: 'pending' as const };
    }
  },
});

/**
 * Migration: Purge all rows from chatroom_workspaceCommitDetail.
 * Required before deploying schema change that adds the `status` discriminated union.
 * Idempotent: safe to run multiple times.
 */
export const purgeWorkspaceCommitDetails = migrations.define({
  table: 'chatroom_workspaceCommitDetail',
  migrateOne: async (ctx, row) => {
    await ctx.db.delete('chatroom_workspaceCommitDetail', row._id);
  },
});

/**
 * Migration: Purge all v1 workspace file tree records.
 * Run before removing compression fields from v1 schema.
 * Usage: npx convex run migrations:run '{"fn": "migrations:purgeWorkspaceFileTree"}'
 */
export const purgeWorkspaceFileTree = migrations.define({
  table: 'chatroom_workspaceFileTree',
  migrateOne: async (ctx, row) => {
    await ctx.db.delete('chatroom_workspaceFileTree', row._id);
  },
});

/**
 * Migration: Purge all v1 workspace full diff records.
 * Run before removing compression fields from v1 schema.
 * Usage: npx convex run migrations:run '{"fn": "migrations:purgeWorkspaceFullDiff"}'
 */
export const purgeWorkspaceFullDiff = migrations.define({
  table: 'chatroom_workspaceFullDiff',
  migrateOne: async (ctx, row) => {
    await ctx.db.delete('chatroom_workspaceFullDiff', row._id);
  },
});

/**
 * Migration: Purge all v1 workspace file content records.
 * Run before removing compression fields from v1 schema.
 * Usage: npx convex run migrations:run '{"fn": "migrations:purgeWorkspaceFileContent"}'
 */
export const purgeWorkspaceFileContent = migrations.define({
  table: 'chatroom_workspaceFileContent',
  migrateOne: async (ctx, row) => {
    await ctx.db.delete('chatroom_workspaceFileContent', row._id);
  },
});

// --- Git State Migrations ---

/**
 * Migration: Drop embedded recentCommits + hasMoreCommits from chatroom_workspaceGitState.
 * The fields were removed from the daemon write path in v1.38.3; this migration
 * cleans up legacy rows so the schema fields can eventually be deleted.
 *
 * Run via:
 *   cd services/backend && npx convex run migrations:run '{"fn":"migrations:dropEmbeddedRecentCommits"}'
 *
 * Idempotent: rows already cleaned are skipped (returns undefined = no patch).
 */
export const dropEmbeddedRecentCommits = migrations.define({
  table: 'chatroom_workspaceGitState',
  migrateOne: async (_ctx, row) => {
    const r = row as Record<string, unknown>;
    if (r.recentCommits !== undefined || r.hasMoreCommits !== undefined) {
      return migrationPatch<Doc<'chatroom_workspaceGitState'>>({
        recentCommits: undefined,
        hasMoreCommits: undefined,
      });
    }
  },
});

// --- Saved Commands Migrations ---

/**
 * Infer scope for rows created before the scope field existed.
 * Used only by backfillSavedCommandScope migration.
 */
export function inferLegacySavedCommandScope(row: {
  chatroomId?: string | undefined;
}): 'user' | 'chatroom' {
  return row.chatroomId ? 'chatroom' : 'user';
}

/**
 * Migration: Backfill scope field for saved commands created before the scope feature.
 * Legacy rows have no scope field — chatroomId present → 'chatroom', otherwise → 'user'.
 *
 * Run via: pnpm migrate  (included in migrations:runAll)
 *
 * Idempotent: rows with scope already set are skipped.
 */
export const backfillSavedCommandScope = migrations.define({
  table: 'chatroom_savedCommands',
  migrateOne: async (_ctx, row) => {
    if (row.scope !== undefined) return;
    return { scope: inferLegacySavedCommandScope(row) };
  },
});

export const migrateTaskEnhancerEnabledSnapshot = migrations.define({
  table: 'chatroom_tasks',
  migrateOne: async (_ctx, task) => {
    if (task.enhancerEnabledAtEnqueue !== undefined || task.plannerEnhancerEnabled === undefined)
      return;
    return { enhancerEnabledAtEnqueue: task.plannerEnhancerEnabled };
  },
});

// --- Conversation mode retirement ---

/**
 * Migration: retire the `code:enhanced` conversation mode from tasks.
 *
 * Rewrites `conversationMode: 'code:enhanced'` to `'code'` and remaps the
 * stored task envelope (`enhanced-team` → `team`, `enhancement` →
 * `implementation`). Must run before the schema narrows, because the narrowed
 * validator rejects the old values.
 *
 * Run via: pnpm migrate (included in migrations:runAll).
 * Idempotent: rows with no old value are skipped (`migrateOne` returns
 * `undefined`), so a second run patches zero rows.
 */
export const retireEnhancedModeTasks = migrations.define({
  table: 'chatroom_tasks',
  migrateOne: async (_ctx, task) => {
    const raw = task as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (retireEnhancedScalarMode(raw.conversationMode)) patch.conversationMode = 'code';
    const envelope = retireEnhancedTaskEnvelope(raw.taskEnvelope);
    if (envelope) patch.taskEnvelope = envelope;
    if (Object.keys(patch).length > 0) return migrationPatch<Doc<'chatroom_tasks'>>(patch);
  },
});

/**
 * Migration: retire the `code:enhanced` conversation mode from queued messages.
 *
 * Same remap as {@link retireEnhancedModeTasks}, applied to the message queue's
 * scalar mode and task envelope. Must run before the schema narrows.
 *
 * Run via: pnpm migrate (included in migrations:runAll). Idempotent.
 */
export const retireEnhancedModeQueuedMessages = migrations.define({
  table: 'chatroom_messageQueue',
  migrateOne: async (_ctx, row) => {
    const raw = row as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (retireEnhancedScalarMode(raw.conversationMode)) patch.conversationMode = 'code';
    const envelope = retireEnhancedTaskEnvelope(raw.taskEnvelope);
    if (envelope) patch.taskEnvelope = envelope;
    if (Object.keys(patch).length > 0) return migrationPatch<Doc<'chatroom_messageQueue'>>(patch);
  },
});

/**
 * Migration: retire the `code:enhanced` conversation mode from scheduled prompts.
 *
 * Scheduled prompts store only a task envelope, so remap the envelope fields
 * (`code:enhanced` → `code`, `enhanced-team` → `team`, `enhancement` →
 * `implementation`). Must run before the schema narrows.
 *
 * Run via: pnpm migrate (included in migrations:runAll). Idempotent.
 */
export const retireEnhancedModeScheduledPrompts = migrations.define({
  table: 'chatroom_scheduledPrompts',
  migrateOne: async (_ctx, prompt) => {
    const raw = prompt as Record<string, unknown>;
    const envelope = retireEnhancedTaskEnvelope(raw.taskEnvelope);
    if (envelope)
      return migrationPatch<Doc<'chatroom_scheduledPrompts'>>({ taskEnvelope: envelope });
  },
});

/**
 * Migration: retire the `code:enhanced` conversation mode from chatroom preferences.
 *
 * Rewrites the stored preference mode `'code:enhanced'` to `'code'`. Must run
 * before the schema narrows.
 *
 * Run via: pnpm migrate (included in migrations:runAll). Idempotent.
 */
export const retireEnhancedModePreferences = migrations.define({
  table: 'chatroom_conversationModePreferences',
  migrateOne: async (_ctx, preference) => {
    const raw = preference as Record<string, unknown>;
    if (retireEnhancedScalarMode(raw.mode)) {
      return migrationPatch<Doc<'chatroom_conversationModePreferences'>>({ mode: 'code' });
    }
  },
});

/**
 * TEMPORARY local cleanup: delete pre-teamRoleKey machine config favorites.
 * Legacy rows stored favorites per (userId, machineId) only and block schema push.
 *
 * Usage (local dev only — NOT in runAll):
 *   cd services/backend && npx convex run migrations:run '{"fn":"migrations:deleteLegacyMachineConfigFavorites"}'
 *
 * After running, restore `teamRoleKey: v.string()` in schema.ts (remove v.optional).
 * Idempotent: rows with teamRoleKey set are skipped.
 */
export const deleteLegacyMachineConfigFavorites = migrations.define({
  table: 'chatroom_machineConfigFavorites',
  migrateOne: async (ctx, row) => {
    if (row.teamRoleKey !== undefined) return;
    await ctx.db.delete('chatroom_machineConfigFavorites', row._id);
  },
});

/**
 * Merge two arrays of machine config favorites, deduplicating by harness+model.
 * Prefers entries from `a` (primary), then appends entries from `b` not already present.
 */
function mergeMachineConfigFavorites(a: FavoriteEntry[], b: FavoriteEntry[]): FavoriteEntry[] {
  const seen = new Set<string>();
  const result: FavoriteEntry[] = [];
  for (const entry of a) {
    const key = `${entry.agentHarness}|${entry.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  for (const entry of b) {
    const key = `${entry.agentHarness}|${entry.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return result;
}

/**
 * Migration: Convert chatroom-scoped machine config favorites to machine-scoped.
 * Legacy key format: chatroom_<id>#team_<team>#role_<role>
 * New key format:    team_<team>#role_<role>
 *
 * Merges duplicate rows for the same normalized scope (dedup by harness+model).
 *
 * Usage (add to runAll after deploy):
 *   cd services/backend && npx convex run migrations:run '{"fn":"migrations:migrateMachineConfigFavoritesToMachineScope"}'
 *
 * Idempotent: rows already in new format are skipped.
 */
export const migrateMachineConfigFavoritesToMachineScope = migrations.define({
  table: 'chatroom_machineConfigFavorites',
  migrateOne: async (ctx, row) => {
    if (!isLegacyMachineFavoriteScopeKey(row.teamRoleKey)) return;
    const newKey = normalizeMachineFavoriteScopeKey(row.teamRoleKey);

    const existing = await ctx.db
      .query('chatroom_machineConfigFavorites')
      .withIndex('by_user_machine_teamRole', (q) =>
        q.eq('userId', row.userId).eq('machineId', row.machineId).eq('teamRoleKey', newKey)
      )
      .first();

    if (existing && existing._id !== row._id) {
      const merged = mergeMachineConfigFavorites(existing.favorites, row.favorites);
      await ctx.db.patch('chatroom_machineConfigFavorites', existing._id, {
        favorites: merged,
        updatedAt: Math.max(existing.updatedAt, row.updatedAt),
      });
      await ctx.db.delete('chatroom_machineConfigFavorites', row._id);
      return;
    }

    return { teamRoleKey: newKey };
  },
});

function rewriteAndDedupeFavorites<T extends HarnessModelFavorite>(favorites: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const entry of favorites) {
    const model = migrateFavoriteModelForHarness(entry.agentHarness, entry.model);
    const key = `${entry.agentHarness}|${model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ ...entry, model });
  }
  return result;
}

function favoritesNeedModelPrefixMigration<T extends HarnessModelFavorite>(
  favorites: T[]
): boolean {
  return favorites.some(
    (favorite) =>
      migrateFavoriteModelForHarness(favorite.agentHarness, favorite.model) !== favorite.model
  );
}

/**
 * Migration: Rewrite stale machine config favorite model ids to provider-prefixed ids.
 * Idempotent: rows whose favorites already use provider prefixes are skipped.
 */
export const migrateMachineConfigFavoriteModelPrefixes = migrations.define({
  table: 'chatroom_machineConfigFavorites',
  migrateOne: async (_ctx, row) => {
    if (!favoritesNeedModelPrefixMigration(row.favorites)) return;
    return {
      favorites: rewriteAndDedupeFavorites(row.favorites),
      updatedAt: Date.now(),
    };
  },
});

/**
 * Migration: Seed per-user standing-instruction history from existing room instructions.
 * For each room with non-empty standingInstructions, upsert into
 * chatroom_standingInstructionHistory for room.ownerId.
 *
 * On first run: inserts distinct (ownerId, content) pairs with useCount=1.
 * Re-runs skip existing (ownerId, contentKey) pairs without bumping useCount.
 * This means if multiple rooms share the same text for one owner, it's recorded
 * once with useCount=1. Live use via upsert/recordUse increments after seeding.
 *
 * Usage: npx convex run migrations:run '{"fn":"migrations:seedStandingInstructionHistory"}'
 * Idempotent: re-run skips pairs that already exist.
 */
export const seedStandingInstructionHistory = migrations.define({
  table: 'chatroom_rooms',
  migrateOne: async (ctx, room) => {
    const content = (room.standingInstructions ?? '').trim();
    if (!content) return;
    if (content.length > 10_000) return;
    if (!room.ownerId) return;
    const contentKey = content;
    const existing = await ctx.db
      .query('chatroom_standingInstructionHistory')
      .withIndex('by_userId_contentKey', (q) =>
        q.eq('userId', room.ownerId).eq('contentKey', contentKey)
      )
      .first();
    if (existing) return;
    const now = Date.now();
    await ctx.db.insert('chatroom_standingInstructionHistory', {
      userId: room.ownerId,
      content,
      contentKey,
      useCount: 1,
      lastUsedAt: room.lastActivityAt ?? now,
      createdAt: now,
    });
  },
});

// --- Standing Instructions Title Migration ---

/**
 * Migration: Rename chatroom_rooms.standingInstructionsName to
 * chatroom_rooms.standingInstructionsTitle.
 *
 * Standing instruction titles are now required; the legacy optional name field
 * is removed. Copies any existing name into title and unsets the old field.
 *
 * Usage: npx convex run migrations:run '{"fn":"migrations:migrateStandingInstructionsNameToTitle"}'
 * Idempotent: rows without a legacy name or with title already set are skipped.
 */
export const migrateStandingInstructionsNameToTitle = migrations.define({
  table: 'chatroom_rooms',
  migrateOne: async (_ctx, room) => {
    const doc = room as Record<string, unknown>;
    const legacyName =
      typeof doc.standingInstructionsName === 'string' ? doc.standingInstructionsName.trim() : '';
    if (!legacyName) return;
    if (doc.standingInstructionsTitle) return;
    return {
      standingInstructionsTitle: legacyName,
      standingInstructionsName: undefined,
    };
  },
});

// --- Workspace File Tree Migrations ---

/**
 * Migration: Backfill legacy workspaces as opted out of file-tree synchronization.
 * Idempotent: workspaces with an explicit setting are left unchanged.
 */
export const backfillWorkspaceFileTreeSyncDisabled = migrations.define({
  table: 'chatroom_workspaces',
  migrateOne: async (_ctx, workspace) => {
    if (workspace.fileTreeSyncEnabled !== undefined) return;
    return { fileTreeSyncEnabled: false };
  },
});

/**
 * Migration: Compact legacy verbose file-tree delta operations to short-key format.
 * Required after PR #1122 changed the stored schema; production rows may still use
 * {operation, path, entryType} shape.
 *
 * Run via: npx convex run migrations:run '{"fn": "migrations:compactWorkspaceFileTreeDeltaOperations"}'
 * Idempotent: rows already compact are skipped.
 */
export const compactWorkspaceFileTreeDeltaOperations = migrations.define({
  table: 'chatroom_workspaceFileTreeDelta',
  migrateOne: async (_ctx, row) => {
    if (!row.operations.some(isVerboseFileTreeDeltaOp)) return;
    return migrationPatch<Doc<'chatroom_workspaceFileTreeDelta'>>({
      operations: expandFileTreeDeltaOperations(row.operations).map(compactFileTreeDeltaOperation),
    });
  },
});

/**
 * Migration: Backfill roleNames from legacy accessLevel.
 * system_admin → ['system_admin'], all others → ['user'].
 */
export const backfillUserRoleNames = migrations.define({
  table: 'users',
  migrateOne: async (_ctx, user) => {
    if (user.roleNames !== undefined) {
      return;
    }
    const roleNames =
      user.accessLevel === 'system_admin' ? (['system_admin'] as const) : (['user'] as const);
    return { roleNames: [...roleNames] };
  },
});

/**
 * Migration: Strip legacy `manager` role from roleNames.
 * Starter now ships only `user` and `system_admin`; forks add custom roles.
 */
export const stripManagerRoleNames = migrations.define({
  table: 'users',
  migrateOne: async (_ctx, user) => {
    if (!user.roleNames?.includes('manager')) {
      return;
    }
    const filtered = user.roleNames.filter((role) => role !== 'manager');
    return { roleNames: filtered.length > 0 ? filtered : ['user'] };
  },
});

/**
 * A row is an ephemeral child when it says so, or when it names a parent. The
 * second test also covers a row written before `type` existed.
 */
function isEphemeralChildRoom(room: Doc<'chatroom_rooms'>): boolean {
  return room.type === 'ephemeral' || room.parentChatroomId !== undefined;
}

/** Gives one unassigned child its inherited team and the parent's legacy fields. */
async function assignInheritedTeamToExistingChild(
  ctx: MutationCtx,
  room: Doc<'chatroom_rooms'>
): Promise<void> {
  if ((await getActiveTeamStructure(ctx, room._id)) !== null) return;
  const inherited = await resolveInheritedTeamAssignment(ctx, room.parentChatroomId ?? null);
  await upsertActiveTeamStructure(ctx, {
    chatroomId: room._id,
    teamStructureId: inherited.teamStructureId,
    updatedBy: room.ownerId,
  });
  const fields = inheritedTeamRoomFields(inherited);
  if (Object.keys(fields).length === 0) return;
  await ctx.db.patch('chatroom_rooms', room._id, fields);
}

/**
 * Gives each existing ephemeral child the team a new child inherits: the
 * parent's active assignment, else the default preset. A child that already has
 * an assignment is skipped, so a rerun changes nothing. A non-preset parent's
 * deprecated persisted roles are copied, because a preset resolves its own.
 *
 * Ordered before `backfillActiveTeamStructures`, which would otherwise assign
 * `duo` to every still-unassigned child in a fresh plan replay.
 */
export const backfillEphemeralChatroomTeams = migrations.define({
  table: 'chatroom_rooms',
  migrateOne: async (ctx, room) => {
    if (!isEphemeralChildRoom(room)) return;
    await assignInheritedTeamToExistingChild(ctx, room);
  },
});

/** Backfill the active static team assignment before legacy room fields are removed. */
export const backfillActiveTeamStructures = migrations.define({
  table: 'chatroom_rooms',
  migrateOne: async (ctx, room) => {
    const existing = await ctx.db
      .query('chatroom_activeTeamStructures')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', room._id))
      .first();
    if (existing) return;

    const legacyTeamId = (room as typeof room & { teamId?: string }).teamId;
    const structure = getTeamStructure({ teamId: legacyTeamId ?? 'duo' });
    await upsertActiveTeamStructure(ctx, {
      chatroomId: room._id,
      teamStructureId: structure.teamStructureId,
      updatedBy: room.ownerId,
    });
  },
});

export const backfillMachineObservedWorkspaceViews = migrations.define({
  table: 'chatroom_machines',
  migrateOne: async (ctx, machine) => {
    const workspaces = await ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_machine', (q) => q.eq('machineId', machine.machineId))
      .collect();
    const chatroomIds = [
      ...new Set(
        workspaces.filter((ws) => isActiveWorkspace(ws.removedAt)).map((ws) => ws.chatroomId)
      ),
    ];
    for (const chatroomId of chatroomIds)
      await rebuildObservedWorkspaceView(ctx, machine.machineId, chatroomId);
  },
});

export const backfillMessageReadModels = migrations.define({
  table: 'chatroom_messages',
  migrateOne: async (ctx, message) => {
    await upsertMessageReadModel(ctx, message);
  },
});

export const backfillMessageReadModelState = migrations.define({
  table: 'chatroom_rooms',
  migrateOne: async (ctx, room) => {
    await ensureMessageReadModelState(ctx, room._id);
  },
});

/**
 * Backfills the message-level New Session marker for rows written before the
 * column existed. Idempotent: rows that already carry the field are skipped, and
 * only markers are patched. Absence stays absence, which means `continue`.
 *
 * Only a page-start user message may carry the marker, so a linked handoff row
 * stays unmarked even when its task requests a new session.
 */
export const backfillMessageStartInNewSession = migrations.define({
  table: 'chatroom_messages',
  // A message row may hold about 1 MiB of content, and `migrateOne` also reads
  // its task row. The library default of 100 rows could read more than Convex's
  // 16 MiB per-mutation read limit, so this batch stays small.
  batchSize: 10,
  migrateOne: async (ctx, message) => {
    if (message.startInNewSession !== undefined || !message.taskId) return;
    if (!startsPage(message)) return;
    const task = await ctx.db.get('chatroom_tasks', message.taskId);
    if (!task || task.chatroomId !== message.chatroomId) return;
    if (!persistedTaskRequestsNewSession(task)) return;
    return { startInNewSession: true };
  },
});

// ========================================
// Batch Runners
// ========================================

/**
 * Backfill materialized agent operational status rows from current configs.
 * Idempotent and safe to resume through the migrations component.
 */
/** Seed one deterministic primary workspace for existing chatrooms. */
export const backfillPrimaryWorkspaceForChatroom = migrations.define({
  table: 'chatroom_workspaces',
  migrateOne: async (ctx, workspace) => {
    if (workspace.removedAt !== undefined) return;

    const existing = await ctx.db
      .query('chatroom_primaryWorkspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', workspace.chatroomId))
      .first();
    if (existing) return;

    const activeWorkspaces = await ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', workspace.chatroomId))
      .filter((q) => q.eq(q.field('removedAt'), undefined))
      .collect();
    const newest = activeWorkspaces.slice().sort((a, b) => b.registeredAt - a.registeredAt)[0];
    if (!newest || newest._id !== workspace._id) return;

    await ctx.db.insert('chatroom_primaryWorkspaces', {
      chatroomId: workspace.chatroomId,
      workspaceId: workspace._id,
      updatedAt: Date.now(),
    });
  },
});

export const stripTimelineMachineSignalFields = migrations.define({
  table: 'chatroom_timelineTaskStatusSignals',
  migrateOne: async (_ctx, row) => {
    const r = row as { targetMachineId?: string | undefined; targetRole?: string | undefined };
    if (r.targetMachineId !== undefined || r.targetRole !== undefined) {
      return { targetMachineId: undefined, targetRole: undefined } as never;
    }
  },
});

/**
 * Backfill the chatroom type. An absent type already means `main`, so this
 * migration changes no behaviour; it only writes the meaning down. It is
 * idempotent and never overwrites a value that is already set.
 */
export const backfillChatroomRoomType = migrations.define({
  table: 'chatroom_rooms',
  migrateOne: async (_ctx, room) => {
    if (room.type !== undefined) return;
    return migrationPatch<Doc<'chatroom_rooms'>>({ type: 'main' });
  },
});

// --- Retired CLI harness data purge (run before the schema narrowing ships) ---
// Each migration is idempotent: rows without a retired harness return undefined
// and are skipped. Rows are read through Record<string, unknown> because the
// schema still accepts the retired literals in PR-A.

/** Delete model filters saved for a retired CLI harness. */
export const purgeRetiredCliHarnessModelFilters = migrations.define({
  table: 'chatroom_machineModelFilters',
  migrateOne: async (ctx, row) => {
    if (isRetiredCliHarness((row as Record<string, unknown>).agentHarness)) {
      await ctx.db.delete('chatroom_machineModelFilters', row._id);
    }
  },
});

/** Delete launch-request snapshots for a retired CLI harness. The user reconfigures the role. */
export const purgeRetiredCliHarnessLaunchRequests = migrations.define({
  table: 'chatroom_agentLastSentLaunchRequests',
  migrateOne: async (ctx, row) => {
    if (isRetiredCliHarness((row as Record<string, unknown>).agentHarness)) {
      await ctx.db.delete('chatroom_agentLastSentLaunchRequests', row._id);
    }
  },
});

/** Drop retired entries from machine config favorites. The list may become []. */
export const purgeRetiredCliHarnessFavorites = migrations.define({
  table: 'chatroom_machineConfigFavorites',
  migrateOne: async (_ctx, row) => {
    const kept = withoutRetiredHarnesses(row.favorites);
    if (kept.length !== row.favorites.length) {
      return migrationPatch<Doc<'chatroom_machineConfigFavorites'>>({ favorites: kept });
    }
  },
});

/**
 * Drop retired harnesses from the machine capability snapshot. Batches are small
 * because these rows can be large (see the 16 MiB precedent above).
 */
export const purgeRetiredCliHarnessCapabilities = migrations.define({
  table: 'chatroom_machineCapabilities',
  batchSize: 10,
  migrateOne: async (_ctx, row) => {
    const patch: Record<string, unknown> = {};
    if (row.availableHarnesses !== undefined) {
      const kept = withoutRetiredHarnessNames(row.availableHarnesses);
      if (kept.length !== row.availableHarnesses.length) patch.availableHarnesses = kept;
    }
    if (row.harnessVersions !== undefined) {
      const entries = Object.entries(row.harnessVersions);
      const kept = entries.filter(([name]) => !isRetiredCliHarness(name));
      if (kept.length !== entries.length) patch.harnessVersions = Object.fromEntries(kept);
    }
    if (Object.keys(patch).length > 0) {
      return migrationPatch<Doc<'chatroom_machineCapabilities'>>(patch);
    }
  },
});

/** Delete queued launch/restart commands that target a retired CLI harness. stop and other commands are kept. */
export const purgeRetiredCliHarnessCommandInbox = migrations.define({
  table: 'chatroom_machineCommandInbox',
  migrateOne: async (ctx, row) => {
    const command = (row as { command?: { type?: unknown; agentHarness?: unknown } }).command;
    const launchesHarness =
      command?.type === 'agent.requestStart' || command?.type === 'agent.restart';
    if (launchesHarness && isRetiredCliHarness(command?.agentHarness)) {
      await ctx.db.delete('chatroom_machineCommandInbox', row._id);
    }
  },
});

/** Delete deprecated desired-config rows for a retired CLI harness. */
export const purgeRetiredCliHarnessDesiredConfigs = migrations.define({
  table: 'chatroom_agentDesiredConfigs',
  migrateOne: async (ctx, row) => {
    if (isRetiredCliHarness((row as Record<string, unknown>).agentHarness)) {
      await ctx.db.delete('chatroom_agentDesiredConfigs', row._id);
    }
  },
});

/** Delete deprecated runtime-state rows for a retired CLI harness. */
export const purgeRetiredCliHarnessRuntimeStates = migrations.define({
  table: 'chatroom_agentRuntimeStates',
  migrateOne: async (ctx, row) => {
    if (isRetiredCliHarness((row as Record<string, unknown>).actualHarness)) {
      await ctx.db.delete('chatroom_agentRuntimeStates', row._id);
    }
  },
});

// --- Breakout rooms retirement (run before the schema narrowing ships) ---

/** Unset the retired breakout parent link. A former breakout room stays as an ordinary room. */
export const unsetRoomBreakoutParent = migrations.define({
  table: 'chatroom_rooms',
  migrateOne: async (_ctx, room) => {
    if (room.breakoutParentId !== undefined) {
      return migrationPatch<Doc<'chatroom_rooms'>>({ breakoutParentId: undefined });
    }
  },
});

/**
 * Unset the retired backlog breakout claim. Backlog rows hold content text, so
 * `batchSize: 25` keeps each batch well clear of Convex's 16 MiB per-mutation read limit
 * (the same limit noted on `unsetMachineLegacyCapabilityFields`).
 */
export const unsetBacklogBreakoutClaim = migrations.define({
  table: 'chatroom_backlog',
  batchSize: 25,
  migrateOne: async (_ctx, item) => {
    if (item.breakoutClaimChatroomId !== undefined || item.breakoutClaimedAt !== undefined) {
      return migrationPatch<Doc<'chatroom_backlog'>>({
        breakoutClaimChatroomId: undefined,
        breakoutClaimedAt: undefined,
      });
    }
  },
});

/** Unset the retired breakout scope marker. The workspace row stays. */
export const unsetWorkspaceBreakoutScope = migrations.define({
  table: 'chatroom_workspaces',
  migrateOne: async (_ctx, workspace) => {
    if (workspace.scope !== undefined) {
      return migrationPatch<Doc<'chatroom_workspaces'>>({ scope: undefined });
    }
  },
});

/** Delete queued commands of the two retired breakout types. Every other command type is kept. */
export const purgeBreakoutMachineCommands = migrations.define({
  table: 'chatroom_machineCommandInbox',
  migrateOne: async (ctx, row) => {
    const type = row.command.type;
    if (type === 'daemon.breakoutEnsure' || type === 'daemon.breakoutStop') {
      await ctx.db.delete('chatroom_machineCommandInbox', row._id);
    }
  },
});

// --- Ephemeral machine fleet retirement (Phase 1; run before the schema narrowing ships) ---

/**
 * Delete every retired machine credential row.
 *
 * The table stays in the schema in Phase 1 so this paginated read works and
 * existing documents validate. Phase 2 drops the table definition after the
 * verification queries prove it is empty.
 */
export const purgeEphemeralMachineCredentials = migrations.define({
  table: 'chatroom_machineCredentials',
  migrateOne: async (ctx, row) => {
    await ctx.db.delete('chatroom_machineCredentials', row._id);
  },
});

/**
 * Delete every retired ephemeral machine row and its machine-scoped data.
 *
 * Uses the shared tombstone-first deletion path so projections, model rows and
 * machine-scoped tables are purged in budgeted batches. The inline purge budget
 * is zero and the batch is small, so one migration transaction cannot exhaust
 * the Convex document budget while processing several machines; the scheduler
 * drains each tombstone through `machineDeletion.purgeBatch`. A registered
 * machine is left untouched. Idempotent: a row already gone is skipped by the
 * scan.
 */
export const purgeEphemeralFleetMachines = migrations.define({
  table: 'chatroom_machines',
  batchSize: 25,
  migrateOne: async (ctx, machine) => {
    if (machine.type !== 'ephemeral') return;
    await startMachineDeletion(ctx, {
      machineId: machine.machineId,
      userId: machine.userId,
      initiatedBy: 'system',
      inlineBudget: 0,
      requireOffline: false,
    });
  },
});

/** Unset the retired ephemeral machine id from setup facts. The setup row stays. */
export const unsetEphemeralSetupMachineId = migrations.define({
  table: 'chatroom_ephemeralSetups',
  migrateOne: async (_ctx, setup) => {
    if (setup.machineId !== undefined) {
      return migrationPatch<Doc<'chatroom_ephemeralSetups'>>({ machineId: undefined });
    }
  },
});

/** Unset the retired Docker capability report fields. The capability row stays. */
export const unsetMachineDockerAvailability = migrations.define({
  table: 'chatroom_machineCapabilities',
  migrateOne: async (_ctx, capabilities) => {
    if (capabilities.dockerAvailable !== undefined || capabilities.dockerCheckedAt !== undefined) {
      return migrationPatch<Doc<'chatroom_machineCapabilities'>>({
        dockerAvailable: undefined,
        dockerCheckedAt: undefined,
      });
    }
  },
});

/**
 * Migration: Unset the retired daemon projection order from chatroom_tasks.
 * Phase 1 keeps `projectionOrder` accepted as an optional schema member while
 * this migration clears stored values; Phase 2 removes the member and this
 * migration. Idempotent: rows without `projectionOrder` are skipped.
 */
export const unsetTaskProjectionOrder = migrations.define({
  table: 'chatroom_tasks',
  migrateOne: async (_ctx, task) => {
    if ((task as Record<string, unknown>).projectionOrder !== undefined) {
      return migrationPatch<Doc<'chatroom_tasks'>>({ projectionOrder: undefined });
    }
  },
});

/**
 * Requeue ephemeral cleanups that the sweep failed for a time reason. A
 * reachable host then removes the copied folder and acknowledges. A
 * host-reported failure keeps its reason and waits for the owner's retry.
 * Idempotent: a requeued row is no longer `failed`.
 */
export const requeueTimeFailedEphemeralCleanups = migrations.define({
  table: 'chatroom_ephemeralSetups',
  migrateOne: async (ctx, setup) => {
    if (setup.deleteState !== 'failed') return;
    if (
      setup.deleteError !== EPHEMERAL_DELETE_HOST_OFFLINE &&
      setup.deleteError !== EPHEMERAL_DELETE_HOST_LOST
    ) {
      return;
    }
    await requeueEphemeralCleanup(ctx, setup, Date.now());
  },
});

/**
 * Migration: Convert remaining legacy launch requests to role placements.
 *
 * P7 contract migration. For every remote launch request of an active team
 * structure whose (chatroomId, role) has no placement, creates the placement
 * from the request the removed legacy reader would have resolved. Idempotent:
 * a row whose (chatroomId, role) already has a placement writes nothing.
 */
async function findLegacyConversionTarget(
  ctx: MutationCtx,
  row: Doc<'chatroom_agentLastSentLaunchRequests'>
): Promise<Doc<'chatroom_agentLastSentLaunchRequests'> | null> {
  if (row.agentType !== 'remote') return null;
  // getLastSentLaunchRequestForRole resolves the active team structure, so a
  // stale-structure row resolves only an active request or nothing.
  const target = await getLastSentLaunchRequestForRole(ctx, {
    chatroomId: row.chatroomId,
    role: row.role,
  });
  if (!target || target.agentType !== 'remote') return null;
  return target;
}

export const convertRemainingLaunchRequests = migrations.define({
  table: 'chatroom_agentLastSentLaunchRequests',
  batchSize: 25,
  migrateOne: async (ctx, row) => {
    const target = await findLegacyConversionTarget(ctx, row);
    if (!target) return;
    const existing = await getRolePlacement(ctx, {
      chatroomId: target.chatroomId,
      role: target.role,
    });
    if (existing) return;
    await recordRolePlacement(ctx, {
      chatroomId: target.chatroomId,
      role: target.role,
      machineId: target.machineId,
      workspaceId: target.workspaceId,
      agentHarness: target.agentHarness,
      model: target.model,
      workingDir: target.workingDir,
      now: target.requestedAt,
    });
  },
});

/**
 * Run all migrations in order.
 * Usage: pnpm migrate  (from repo root; CI uses the same command with CONVEX_DEPLOY_KEY set)
 *
 * Migrations are run sequentially. Each migration tracks its own progress —
 * if interrupted, it will resume from where it left off on the next run.
 */
const allMigrationReferences = [
  // Session & User
  internal.migrations.unsetSessionExpiration,
  internal.migrations.unsetCliSessionExpiration,
  internal.migrations.unsetMachineDaemonConnected,
  internal.migrations.unsetMachineLegacyCapabilityFields,
  internal.migrations.migrateMachineAvailableModelsToTable,
  internal.migrations.migrateMachineAvailableModelsToHarnessRows,
  internal.migrations.unsetAgentRoleDaemonConnected,
  internal.migrations.unsetMachineLivenessDaemonConnected,
  internal.migrations.setUserAccessLevelDefault,
  // Last-at projections
  internal.migrations.backfillCliSessionLastUsedAt,
  internal.migrations.backfillSessionLastActivityAt,
  // Machine & Agent Config
  internal.migrations.stripParticipantStaleFields,
  internal.migrations.deleteLegacyMessageQueueDocuments,
  internal.migrations.migrateQueuedTasks,
  // Cleanup
  internal.migrations.purgeWorkspaceCommitDetails,
  internal.migrations.stripTimelineMachineSignalFields,
  // Workspace File Tree
  internal.migrations.backfillWorkspaceFileTreeSyncDisabled,
  internal.migrations.compactWorkspaceFileTreeDeltaOperations,
  // Git State
  internal.migrations.dropEmbeddedRecentCommits,
  // Saved Commands
  internal.migrations.backfillSavedCommandScope,
  internal.migrations.migrateTaskEnhancerEnabledSnapshot,
  // Conversation mode retirement (run before the schema narrowing ships)
  internal.migrations.retireEnhancedModeTasks,
  internal.migrations.retireEnhancedModeQueuedMessages,
  internal.migrations.retireEnhancedModeScheduledPrompts,
  internal.migrations.retireEnhancedModePreferences,
  // Machine Config Favorites
  internal.migrations.migrateMachineConfigFavoritesToMachineScope,
  internal.migrations.migrateMachineConfigFavoriteModelPrefixes,
  // Standing Instructions History
  internal.migrations.seedStandingInstructionHistory,
  // Standing Instructions Title
  internal.migrations.migrateStandingInstructionsNameToTitle,
  // RBAC
  internal.migrations.backfillUserRoleNames,
  internal.migrations.stripManagerRoleNames,
  // Ephemeral children inherit their parent's team. Run before the legacy
  // backfill, which assigns `duo` to every room that is still unassigned.
  internal.migrations.backfillEphemeralChatroomTeams,
  internal.migrations.backfillActiveTeamStructures,
  internal.migrations.backfillMachineObservedWorkspaceViews,
  internal.migrations.backfillPrimaryWorkspaceForChatroom,
  // Chatroom type (run before the later slice makes the field mandatory)
  internal.migrations.backfillChatroomRoomType,
  internal.migrations.backfillMessageReadModels,
  internal.migrations.backfillMessageReadModelState,
  internal.migrations.backfillMessageStartInNewSession,
  // Retired CLI harness data purge (run before the schema narrowing ships)
  internal.migrations.purgeRetiredCliHarnessModelFilters,
  internal.migrations.purgeRetiredCliHarnessLaunchRequests,
  internal.migrations.purgeRetiredCliHarnessFavorites,
  internal.migrations.purgeRetiredCliHarnessCapabilities,
  internal.migrations.purgeRetiredCliHarnessCommandInbox,
  internal.migrations.purgeRetiredCliHarnessDesiredConfigs,
  internal.migrations.purgeRetiredCliHarnessRuntimeStates,
  // Breakout rooms retirement (run before the schema narrowing ships)
  internal.migrations.unsetRoomBreakoutParent,
  internal.migrations.unsetBacklogBreakoutClaim,
  internal.migrations.unsetWorkspaceBreakoutScope,
  internal.migrations.purgeBreakoutMachineCommands,
  // Ephemeral machine fleet retirement (Phase 1; run before the schema narrowing ships)
  internal.migrations.purgeEphemeralMachineCredentials,
  internal.migrations.purgeEphemeralFleetMachines,
  internal.migrations.unsetEphemeralSetupMachineId,
  internal.migrations.unsetMachineDockerAvailability,
  // Ephemeral cleanup requeue after the delete deadline fix
  internal.migrations.requeueTimeFailedEphemeralCleanups,
  // Task delivery placement contract (run before dropping the legacy task inbox)
  internal.migrations.convertRemainingLaunchRequests,
  // Active task header projection backfill (reads full task docs — run last)
  internal.migrations.backfillActiveTaskHeaders,
  // Document list header projection backfill (reads full artifact docs — run last)
  internal.migrations.backfillDocumentHeaders,
  // Delivery-failure projection backfill (reads full task docs — run last)
  internal.migrations.backfillTaskDeliveryFailures,
  // Task projection order retirement (Phase 1; run before the Phase 2 schema narrowing ships)
  internal.migrations.unsetTaskProjectionOrder,
] as unknown as MigrationFunctionReference[];

export const runAll = migrations.runner(allMigrationReferences);

/**
 * Returns status for the migrations in the current, ordered migration plan.
 *
 * This is intentionally scoped to `allMigrationReferences` rather than
 * returning every migration known to the component, since old migrations may
 * have been removed from the plan but remain in the component's history.
 * The one-off migration script uses this to report and poll only the work in
 * the current plan.
 */
export const getRunAllStatus = query({
  args: {},
  handler: async (ctx) => {
    // @convex-dev/migrations returns explicitly named statuses newest-first;
    // expose the same oldest-first order used by runAll's serial plan.
    const statuses = await migrations.getStatus(ctx, {
      migrations: allMigrationReferences,
    });
    return statuses.reverse();
  },
});
