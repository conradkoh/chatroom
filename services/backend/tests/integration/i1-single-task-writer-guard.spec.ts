/**
 * I1 — one writer per durable state fact (task lifecycle).
 *
 * The daemon owns native task lifecycle state; the single Convex writer for a
 * daemon-owned task status is the task projection apply use case. Convex
 * `transitionTask` callers are limited to the custom-role exception (stack
 * escalation 1): `claimTask`, `readTask`, and the unplaced `completeTaskById`
 * path. Ingress creation inserts a pending task with no status transition.
 *
 * This static check fails when a new `transitionTask` caller or a new
 * `chatroom_tasks` writer appears outside the documented owners, or when a
 * retired legacy mutation comes back.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

const BACKEND_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DOMAIN_ROOT = join(BACKEND_ROOT, 'src/domain');
const CONVEX_ROOT = join(BACKEND_ROOT, 'convex');

/**
 * Files allowed to call or define `transitionTask`. The two definitions wrap
 * the FSM; the three callers are the documented custom-role exception.
 */
const TRANSITION_TASK_ALLOWLIST = new Set([
  'convex/lib/taskStateMachine.ts',
  'src/domain/usecase/task/transition-task.ts',
  'src/domain/usecase/task/acknowledge-pending-task.ts',
  'src/domain/usecase/task/read-task.ts',
  'convex/tasks.ts',
]);

/**
 * Files allowed to write the `chatroom_tasks` table. Each entry names its
 * owner; a new writer must add an entry with a comment explaining the field
 * and the decision boundary.
 */
const TASK_TABLE_WRITERS = new Set([
  // Ingress: insert a pending task only.
  'src/domain/usecase/task/create-task.ts',
  // The single status projection writer.
  'src/domain/usecase/task/apply-task-projection.ts',
  // Custom-role exception: the unplaced completeTaskById path and the FSM.
  'convex/lib/taskStateMachine.ts',
  'convex/tasks.ts',
  // Non-status fields: content, session policy, delete, deliveryFailure.
  'src/domain/usecase/task/update-user-message-or-task.ts',
  'src/domain/usecase/task/consume-task-start-in-new-session.ts',
  'src/domain/usecase/task/delete-user-message-or-task.ts',
  'src/domain/usecase/machine/record-task-delivery-failure.ts',
  'src/domain/usecase/machine/clear-task-delivery-failure.ts',
  // Non-status field: syncFailure.
  'src/domain/usecase/machine/record-task-sync-failure.ts',
  'src/domain/usecase/machine/clear-task-sync-failure.ts',
  'src/domain/usecase/agent/stop-role.ts',
  'convex/chatroomCleanup.ts',
]);

/** Retired legacy task paths that must not return as exported Convex functions. */
const RETIRED_CONVEX_EXPORTS: readonly { readonly file: string; readonly name: string }[] = [
  { file: 'convex/tasks.ts', name: 'releaseTaskAfterTurnFailure' },
  { file: 'convex/daemon/taskStatus.ts', name: 'releaseMachineTasks' },
];

/** Deleted dual-owner use cases that must not return. */
const RETIRED_LEGACY_FILES: readonly string[] = [
  'convex/daemon/agentConfigInbox.ts',
  'src/domain/usecase/agent/read-chatroom-status-rows.ts',
  'src/domain/usecase/task/apply-task-read-intent.ts',
  'src/domain/usecase/task/release-task-after-turn-failure.ts',
  'src/domain/usecase/task/release-tasks-on-agent-exit.ts',
  'src/domain/usecase/task/release-tasks-on-daemon-shutdown.ts',
];

function sourceFiles(root: string, skipGenerated: boolean): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      if (skipGenerated && entry.name === '_generated') continue;
      files.push(...sourceFiles(full, skipGenerated));
      continue;
    }
    if (!entry.name.endsWith('.ts')) continue;
    if (entry.name.endsWith('.spec.ts') || entry.name.endsWith('.test.ts')) continue;
    files.push(full);
  }
  return files;
}

function relativeToBackend(file: string): string {
  return relative(BACKEND_ROOT, file).split(sep).join('/');
}

const TRANSITION_CALL = /\btransitionTask\s*\(/;
const TASK_TABLE_WRITE =
  /\bdb\s*\.\s*(?:patch|insert|replace|delete)\s*\(\s*['"]chatroom_tasks['"]/;

describe('I1 single task writer guard', () => {
  test('transitionTask callers are the single projection path and the custom-role exception', () => {
    const callers: string[] = [];
    for (const file of [...sourceFiles(DOMAIN_ROOT, false), ...sourceFiles(CONVEX_ROOT, true)]) {
      if (!TRANSITION_CALL.test(readFileSync(file, 'utf8'))) continue;
      callers.push(relativeToBackend(file));
    }
    expect(callers.sort()).toEqual([...TRANSITION_TASK_ALLOWLIST].sort());
  });

  test('chatroom_tasks writers stay inside the documented owners', () => {
    const writers: string[] = [];
    for (const file of [...sourceFiles(DOMAIN_ROOT, false), ...sourceFiles(CONVEX_ROOT, true)]) {
      if (!TASK_TABLE_WRITE.test(readFileSync(file, 'utf8'))) continue;
      writers.push(relativeToBackend(file));
    }
    expect(writers.sort()).toEqual([...TASK_TABLE_WRITERS].sort());
  });

  test('retired legacy task release mutations are absent', () => {
    for (const { file, name } of RETIRED_CONVEX_EXPORTS) {
      const text = readFileSync(join(BACKEND_ROOT, file), 'utf8');
      expect(text).not.toMatch(new RegExp(`export\\s+const\\s+${name}\\b`));
    }
  });

  test('the retired legacy use case files are absent', () => {
    for (const file of RETIRED_LEGACY_FILES) {
      expect(() => readFileSync(join(BACKEND_ROOT, file), 'utf8'), file).toThrow();
    }
  });

  test('the pre-stream agent-config inbox and task_read fact are absent', () => {
    const validator = readFileSync(
      join(BACKEND_ROOT, 'convex/validators/agent_lifecycle_fact.ts'),
      'utf8'
    );
    expect(validator).not.toContain('task_read');
  });
});
