/**
 * G4 duplicate-subscription guard — legacy command-loop must not WS-subscribe
 * queries already covered by inbound sources in inbound-registry.ts.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const cliPackageRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');

const V2_SUBSCRIBED_QUERIES = [
  'api.workspaces.getPendingRequestsForWorkspace',
  'api.workspaceFiles.getPendingFileTreeRequests',
  'api.workspaceFiles.getPendingFileContentRequests',
  'api.workspaceFiles.getPendingFileWriteRequests',
  'api.workspaces.listRecentlyObservedWorkspacesForMachine',
  'api.daemon.commands.listActionableCommandRuns',
  'api.daemon.machineCommandInbox.watchNext',
  'api.daemon.taskStatus.listActive',
  'api.workspaces.listRegisteredWorkingDirsForMachine',
  'api.daemon.commands.listRunsWithLogObservers',
  'api.folderBrowse.daemonPending',
] as const;

/** Queries that moved into `inbound/` in P3, each with exactly one source. */
const MOVED_WATCH_QUERIES = [
  'api.daemon.machineActionStream.getHead',
  'api.workspaces.listRegisteredWorkingDirsForMachine',
  'api.daemon.commands.listRunsWithLogObservers',
  'api.folderBrowse.daemonPending',
] as const;

const LEGACY_INIT_FILES_TO_GUARD = [
  'src/daemon/entry/files/file-tree-subscription.ts',
  'src/daemon/entry/files/file-content-subscription.ts',
  'src/daemon/entry/files/file-write-subscription.ts',
  'src/daemon/entry/daemon-runtime.ts',
] as const;

function readRepoFile(relPath: string): string {
  return readFileSync(join(cliPackageRoot, relPath), 'utf8');
}

/** Every non-test TypeScript file under `dir`, with its source text. */
function listProductionSources(dir: string): { path: string; source: string }[] {
  const sources: { path: string; source: string }[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      sources.push(...listProductionSources(full));
      continue;
    }
    if (!entry.endsWith('.ts') || entry.endsWith('.test.ts') || entry.endsWith('.spec.ts'))
      continue;
    sources.push({ path: full, source: readFileSync(full, 'utf8') });
  }
  return sources;
}

describe('inbound-registry duplicate guard (G4)', () => {
  it('inbound-registry wires all migrated inbound contexts', () => {
    const registrySource = readRepoFile('src/daemon/entry/inbound-registry.ts');
    expect(registrySource).toContain('startMachineCommandInbox');
    expect(registrySource).not.toContain('infrastructure/convex/subscribers/machine-command-inbox');
    expect(registrySource).not.toContain('startCommandEventsSubscriber');
    expect(registrySource).not.toContain('getCommandEvents');
    expect(registrySource).toContain('startCommandRunSubscriber');
    expect(registrySource).toContain('startGitRequestSubscriber');
    expect(registrySource).toContain('startFileTreeRequestSubscriber');
    expect(registrySource).toContain('startFileTreeReleaseRequestSubscriber');
    expect(registrySource).toContain('startFileContentRequestSubscriber');
    expect(registrySource).toContain('startFileWriteRequestSubscriber');
    expect(registrySource).toContain('startAgenticQuerySessionSubscriber');
    expect(registrySource).toContain('startAgenticQueryPromptSubscriber');
  });

  it('git-request source does not WS-subscribe the machine-wide query', () => {
    const source = readRepoFile('src/daemon/inbound/pending-rows/git-request.ts');
    expect(source).not.toMatch(/onUpdate\([\s\S]*api\.workspaces\.getPendingRequests[,)\]]/);
  });

  it('legacy daemon-start does not onUpdate migrated Convex queries', () => {
    for (const relPath of LEGACY_INIT_FILES_TO_GUARD) {
      const source = readRepoFile(relPath);
      for (const query of V2_SUBSCRIBED_QUERIES) {
        expect(
          source,
          `${relPath} must not WS-subscribe ${query} (inbound source is sole listener)`
        ).not.toMatch(new RegExp(`\\.onUpdate\\([\\s\\S]*${query.replace(/\./g, '\\.')}`));
      }
    }
  });

  it('legacy worker init does not import WS subscriber starters', () => {
    const forbidden = [
      'startMessageSubscriber',
      'startSessionSubscriber',
      'startCommandSubscriber',
      'runDualChannelFeedLive',
      'runIncrementalSubscribeLive',
    ];
    for (const relPath of LEGACY_INIT_FILES_TO_GUARD) {
      const source = readRepoFile(relPath);
      for (const name of forbidden) {
        expect(source, `${relPath} should not call ${name}`).not.toContain(`${name}(`);
      }
    }
  });

  it('moved command inbox source owns the watchNext query', () => {
    const source = readRepoFile('src/daemon/inbound/command-inbox/machine-command-inbox.ts');
    expect(source).toContain('api.daemon.machineCommandInbox.watchNext');
  });

  it('task-service does not watch the retired task-status feed', () => {
    const serviceSource = readRepoFile('src/daemon/services/task-service/service/task-service.ts');
    expect(serviceSource).not.toMatch(/\.onUpdate\(/);
    expect(serviceSource).not.toContain('api.daemon.taskStatus.listActive');
  });

  it('no inbound source watches daemon.taskStatus.listActive', () => {
    const sources = listProductionSources(join(cliPackageRoot, 'src/daemon/inbound'));
    const watchers = sources.filter(
      ({ source }) =>
        source.includes('api.daemon.taskStatus.listActive') &&
        (source.includes('startConvexSubscription') || /\.onUpdate\s*\(/.test(source))
    );
    expect(watchers.map(({ path }) => path)).toEqual([]);
  });

  it('one inbound source or slice adapter owns each P3 watch query', () => {
    const sources = [
      ...listProductionSources(join(cliPackageRoot, 'src/daemon/inbound')),
      ...listProductionSources(join(cliPackageRoot, 'src/daemon/action-stream/adapters')),
    ];
    for (const query of MOVED_WATCH_QUERIES) {
      // A source owns a watch when it declares the subscription; a read-only
      // transport adapter that calls the same query is not a second watch.
      const owners = sources.filter(
        ({ source }) =>
          source.includes(query) &&
          (source.includes('startConvexSubscription') || /\.onUpdate\s*\(/.test(source))
      );
      expect(
        owners.map(({ path }) => path),
        `${query} must have exactly one inbound source`
      ).toHaveLength(1);
    }
  });

  it('workspace membership has one watch shared by the service and the git-request source', () => {
    const feedSource = readRepoFile('src/daemon/inbound/state-feed/workspace-membership-feed.ts');
    expect(feedSource).toContain('api.workspaces.listRegisteredWorkingDirsForMachine');

    const serviceSource = readRepoFile(
      'src/daemon/services/workspace-service/service/workspace-service.ts'
    );
    expect(serviceSource).not.toMatch(/\.onUpdate\s*\(/);
    expect(serviceSource).toContain('WorkspaceMembershipFeed');

    const gitRequestSource = readRepoFile('src/daemon/inbound/pending-rows/git-request.ts');
    expect(gitRequestSource).toContain('WorkspaceMembershipFeed');
    expect(gitRequestSource).not.toContain('listRegisteredWorkingDirsForMachine');
  });

  it('only inbound sources call onUpdate, and each source has at most one call site', () => {
    const daemonSources = listProductionSources(join(cliPackageRoot, 'src/daemon'));
    const outsideInbound = daemonSources
      .filter(({ path }) => !path.includes(`${sep}inbound${sep}`))
      .filter(({ source }) => /\.onUpdate\s*\(/.test(source))
      .map(({ path }) => path);
    expect(outsideInbound).toEqual([]);

    const inboundSources = daemonSources.filter(
      ({ path }) => !path.includes(`${sep}inbound${sep}core${sep}`)
    );
    const multipleWatches = inboundSources
      .filter(({ source }) => (source.match(/\.onUpdate\s*\(/g) ?? []).length > 1)
      .map(({ path }) => path);
    expect(multipleWatches).toEqual([]);
  });

  it('entry builds the handlers without owning a watch', () => {
    for (const relPath of [
      'src/daemon/domain/usecase/observe-command-runs.ts',
      'src/daemon/entry/folder-browse/start-folder-browse.ts',
    ]) {
      expect(readRepoFile(relPath), `${relPath} must not watch`).not.toMatch(/\.onUpdate\s*\(/);
    }
  });
});
