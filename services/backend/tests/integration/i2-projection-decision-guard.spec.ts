/**
 * I2 — no Convex domain decision reads a daemon-fed projection.
 *
 * `chatroom_agentRoleStatusReadModel` and `chatroom_activeTaskHeaders` are
 * projections the daemon feeds. Convex writes them and renders them, but a
 * domain use case must never read one to accept, reject, block, or complete an
 * action. This static check fails when a non-test source file under
 * `services/backend/src/domain` names either table outside the explicit
 * projector and query allowlist.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

const BACKEND_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DOMAIN_ROOT = join(BACKEND_ROOT, 'src/domain');
const CONVEX_ROOT = join(BACKEND_ROOT, 'convex');

/** The daemon-fed projection tables a domain decision must never read. */
const FORBIDDEN_TABLES = [
  'chatroom_agentRoleStatusReadModel',
  'chatroom_activeTaskHeaders',
] as const;

/**
 * Files allowed to name a projection table. Projectors write the read model and
 * query assembly renders it; a domain decision never reads one.
 */
const ALLOWLIST = new Set([
  // Projectors, stop-completion reconciliation, and the bounded query reader.
  'usecase/agent/project-agent-role-status-read-model.ts',
  'usecase/agent/project-agent-lifecycle-fact.ts',
  'usecase/agent/reconcile-agent-status-after-stop.ts',
  'usecase/agent/team-switch-stop.ts',
  // Query assembly and read-model helpers.
  'usecase/chatroom/get-agent-view-status.ts',
  'usecase/chatroom-transfer/registry.ts',
  'usecase/machine/list-assigned-task-status-for-machine.ts',
  'usecase/machine/write-workspace-task-inbox-event.ts',
  'usecase/task/active-task-header.ts',
  'usecase/machine/machine-scoped-tables.ts',
]);

/**
 * Convex-layer files allowed to name a daemon-fed projection: the schema
 * declaration, migration rollback, test seeding, and web read-model queries
 * that render the projection for the UI. No mutation or domain decision may
 * read one.
 */
const CONVEX_ALLOWLIST = new Set([
  'convex/agentWorkspaces.ts',
  'convex/agents.ts',
  'convex/chatrooms.ts',
  'convex/e2e.ts',
  'convex/migrations.ts',
  'convex/schema.ts',
]);

/** The PR 11 decision paths this check must keep free of projection reads. */
const PR_11_DECISION_PATHS = [
  'usecase/agent/request-chatroom-workspace-agent-stop.ts',
  'usecase/agent/message-wake-target.ts',
  'usecase/agent/agent-exited.ts',
  'usecase/team/update-team.ts',
  'usecase/workspace/switch-chatroom-workspace.ts',
];

/** The PR 12 start and restart admission paths this check must keep free. */
const PR_12_ADMISSION_PATHS = [
  'usecase/agent/authorize-agent-start.ts',
  'usecase/agent/apply-agent-config.ts',
  'usecase/agent/apply-agent-model-preset.ts',
  'usecase/agent/apply-to-machine.ts',
  'usecase/agent/apply-to-machine-run.ts',
  'usecase/agent/agent-model-presets.ts',
  'usecase/agent/top-agent-favorites.ts',
  'usecase/agent/start-agent-from-current-config.ts',
  'usecase/agent/request-chatroom-agent-operation.ts',
  'usecase/agent/workspace-live-start.ts',
];

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...sourceFiles(full));
      continue;
    }
    if (!entry.name.endsWith('.ts')) continue;
    if (entry.name.endsWith('.spec.ts') || entry.name.endsWith('.test.ts')) continue;
    files.push(full);
  }
  return files;
}

function domainPathOf(file: string): string {
  return relative(DOMAIN_ROOT, file).split(sep).join('/');
}

function tablesIn(text: string): string[] {
  return FORBIDDEN_TABLES.filter((table) => text.includes(table));
}

describe('I2 projection decision guard', () => {
  test('no domain file reads a daemon-fed projection outside the allowlist', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(DOMAIN_ROOT)) {
      const rel = domainPathOf(file);
      if (ALLOWLIST.has(rel)) continue;
      for (const table of tablesIn(readFileSync(file, 'utf8'))) {
        offenders.push(`${rel} reads ${table}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('stop planning, wake, exit guard, and row deletes read no projection', () => {
    for (const rel of PR_11_DECISION_PATHS) {
      expect(ALLOWLIST.has(rel)).toBe(false);
      const text = readFileSync(join(DOMAIN_ROOT, rel), 'utf8');
      expect(tablesIn(text)).toEqual([]);
    }
  });

  test('start and restart admission reads no daemon-fed status projection', () => {
    for (const rel of PR_12_ADMISSION_PATHS) {
      expect(ALLOWLIST.has(rel)).toBe(false);
      const text = readFileSync(join(DOMAIN_ROOT, rel), 'utf8');
      expect(tablesIn(text)).toEqual([]);
      expect(text).not.toMatch(/already_online|hasLiveWorker|isTargetRunning/);
    }
  });

  test('every allowlisted domain file still exists', () => {
    for (const rel of ALLOWLIST) {
      expect(existsSync(join(DOMAIN_ROOT, rel)), rel).toBe(true);
    }
  });

  test('no Convex file outside the render and schema allowlist names a daemon-fed projection', () => {
    const offenders: string[] = [];
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '_generated') continue;
          walk(full);
          continue;
        }
        if (!entry.name.endsWith('.ts')) continue;
        if (entry.name.endsWith('.spec.ts') || entry.name.endsWith('.test.ts')) continue;
        files.push(full);
      }
    };
    walk(CONVEX_ROOT);
    for (const file of files) {
      const rel = relative(BACKEND_ROOT, file).split(sep).join('/');
      if (CONVEX_ALLOWLIST.has(rel)) continue;
      const tables = tablesIn(readFileSync(file, 'utf8'));
      if (tables.length > 0) offenders.push(`${rel} reads ${tables.join(', ')}`);
    }
    expect(offenders).toEqual([]);
  });
});
