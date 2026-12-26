/**
 * I7 — no CLI bypass of the daemon for daemon-owned state.
 *
 * CLI commands route daemon-owned task state through the daemon CLI gateway.
 * Direct backend mutations and queries for daemon-owned state remain only at
 * their one documented adapter, or on the custom-role exception (stack
 * escalation 1): the `get-next-task` claim and the custom-role task read.
 *
 * This static check fails when a new production CLI file calls a daemon-owned
 * endpoint directly.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const cliSrcRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');

type Rule = { readonly pattern: RegExp; readonly allow: ReadonlySet<string>; readonly why: string };

const DIRECT_CALL_RULES: readonly Rule[] = [
  {
    pattern: /api\.messages\.handoff\b/,
    allow: new Set(['daemon/services/cli-gateway-service/service/cli-gateway-service.ts']),
    why: 'handoff routes through the daemon CLI gateway',
  },
  {
    pattern: /api\.tasks\.claimTask\b/,
    allow: new Set(['commands/get-next-task/session.ts']),
    why: 'only the custom-agent get-next-task claim stays direct',
  },
  {
    pattern: /api\.tasks\.readTask\b/,
    allow: new Set(['commands/task/read/index.ts']),
    why: 'placed tasks read through the daemon CLI gateway; custom roles keep direct read',
  },
  {
    pattern: /api\.tasks\.completeTaskById\b/,
    allow: new Set(),
    why: 'task completion is daemon-owned',
  },
  {
    pattern: /api\.tasks\.releaseTaskAfterTurnFailure\b/,
    allow: new Set(),
    why: 'turn-failure release is daemon-owned',
  },
  {
    pattern: /api\.daemon\.taskStatus\.releaseMachineTasks\b/,
    allow: new Set(),
    why: 'shutdown release is daemon-owned',
  },
  {
    pattern: /api\.daemon\.agentConfigInbox\b/,
    allow: new Set(),
    why: 'the machine action stream is the only configuration feed',
  },
  {
    pattern: /api\.daemon\.taskProjection\.apply\b/,
    allow: new Set([
      'daemon/services/task-service/infrastructure/adapters/convex-native-task-delivery-gateway.ts',
    ]),
    why: 'the task projection writer adapter is the single projection call site',
  },
  {
    pattern: /api\.daemon\.taskStatus\./,
    allow: new Set([
      'daemon/services/task-service/infrastructure/adapters/convex-native-task-delivery-gateway.ts',
    ]),
    why: 'task status calls stay in the task gateway adapter',
  },
  {
    pattern: /api\.daemon\.machineActionStream\./,
    allow: new Set([
      'daemon/action-stream/adapters/convex-machine-action-stream-gateway.ts',
      'daemon/action-stream/adapters/machine-action-stream-feed.ts',
    ]),
    why: 'the machine action stream calls stay in its inbound gateway',
  },
  {
    pattern:
      /api\.daemon\.machineCommandInbox\.(claimNext|claimNextBatch|renewClaim|acknowledge)\b/,
    allow: new Set(['daemon/inbound/command-inbox/machine-command-inbox.ts']),
    why: 'the legacy command claim path stays in its one inbound source',
  },
];

function productionSources(root: string): { path: string; source: string }[] {
  const out: { path: string; source: string }[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'convex-api' || entry.name === 'testing') continue;
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('.ts')) continue;
      if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.spec.ts')) continue;
      const rel = relative(cliSrcRoot, full).split(sep).join('/');
      if (rel === 'api.ts') continue;
      out.push({ path: rel, source: readFileSync(full, 'utf8') });
    }
  };
  walk(root);
  return out;
}

describe('I7 daemon-owned state write guard', () => {
  it('no production CLI file calls a daemon-owned endpoint outside its adapter', () => {
    const offenders: string[] = [];
    for (const { path, source } of productionSources(cliSrcRoot)) {
      for (const rule of DIRECT_CALL_RULES) {
        if (!rule.pattern.test(source)) continue;
        if (rule.allow.has(path)) continue;
        offenders.push(`${path}: ${rule.why}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('placed task reads route through the CLI gateway and keep the custom-role fallback', () => {
    const read = readFileSync(join(cliSrcRoot, 'commands/task/read/index.ts'), 'utf8');
    expect(read).toContain('gateway.taskRead(');
    expect(read).toContain('isDaemonPlacedRole(');
  });
});
