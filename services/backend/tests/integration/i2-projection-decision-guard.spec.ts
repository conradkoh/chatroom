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

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

const DOMAIN_ROOT = fileURLToPath(new URL('../../src/domain', import.meta.url));

/** The daemon-fed projection tables a domain decision must never read. */
const FORBIDDEN_TABLES = [
  'chatroom_agentRoleStatusReadModel',
  'chatroom_activeTaskHeaders',
] as const;

/**
 * Files allowed to name a projection table. Projectors write the read model,
 * query assembly renders it, and the PR 12 start-admission files still read it
 * until PR 12 removes those reads.
 */
const ALLOWLIST = new Set([
  // Projectors, stop-completion reconciliation, and the bounded query reader.
  'usecase/agent/project-agent-role-status-read-model.ts',
  'usecase/agent/project-agent-lifecycle-fact.ts',
  'usecase/agent/reconcile-agent-status-after-stop.ts',
  'usecase/agent/team-switch-stop.ts',
  'usecase/agent/read-chatroom-status-rows.ts',
  // Query assembly and read-model helpers.
  'usecase/agent/workspace-role-row.ts',
  'usecase/agent/workspace-role-status.ts',
  'usecase/chatroom/get-agent-view-status.ts',
  'usecase/chatroom-transfer/registry.ts',
  'usecase/machine/list-assigned-task-status-for-machine.ts',
  'usecase/machine/write-workspace-task-inbox-event.ts',
  'usecase/task/active-task-header.ts',
  'usecase/machine/machine-scoped-tables.ts',
  // Start admission: PR 12 removes these reads.
  'usecase/agent/agent-model-presets.ts',
  'usecase/agent/apply-agent-config.ts',
  'usecase/agent/apply-to-machine.ts',
  'usecase/agent/authorize-agent-start.ts',
  'usecase/agent/request-chatroom-agent-operation.ts',
  'usecase/agent/start-agent-from-current-config.ts',
  'usecase/agent/workspace-live-start.ts',
]);

/** The PR 11 decision paths this check must keep free of projection reads. */
const PR_11_DECISION_PATHS = [
  'usecase/agent/request-chatroom-workspace-agent-stop.ts',
  'usecase/agent/message-wake-target.ts',
  'usecase/agent/agent-exited.ts',
  'usecase/team/update-team.ts',
  'usecase/workspace/switch-chatroom-workspace.ts',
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
});
