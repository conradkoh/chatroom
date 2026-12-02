import { openBrowser } from './open-browser.js';
import { ConvexBackupService } from './server/convex-backup-service.js';
import { createAppServer } from './server/create-server.js';
import { loadRuntimeDefaults } from './server/load-runtime-defaults.js';
import { parseLocalConfig } from './server/parse-config.js';
import { ProcessManager } from './server/process-manager.js';
import { findRepoRoot } from './server/repo-root.js';
import { RepoUpdateService } from './server/repo-update-service.js';

const repoRoot = findRepoRoot();

async function main(): Promise<void> {
  const launchConfig = parseLocalConfig(repoRoot);
  const defaults = loadRuntimeDefaults(repoRoot, launchConfig.managerPort);
  const manager = new ProcessManager(repoRoot, launchConfig.managerPort);
  const repoUpdate = new RepoUpdateService(repoRoot);
  repoUpdate.startPolling();
  const backupService = new ConvexBackupService(repoRoot);
  const app = await createAppServer(manager, launchConfig, defaults, repoUpdate, backupService);

  let shuttingDown = false;
  let signalCount = 0;

  const forceExit = (code: number) => {
    process.exit(code);
  };

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stderr.write(`\n${signal} received — stopping all processes...\n`);

    const forceExitTimer = setTimeout(() => process.exit(0), 10_000);
    forceExitTimer.unref();

    try {
      repoUpdate.stopPolling();
      await manager.stopStack();
      await app.close();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Shutdown error: ${message}\n`);
    } finally {
      clearTimeout(forceExitTimer);
      process.exit(0);
    }
  };

  const handleSignal = (signal: NodeJS.Signals) => {
    signalCount += 1;
    if (signalCount >= 2) {
      process.stderr.write(`\n${signal} received again — forcing immediate exit.\n`);
      forceExit(1);
      return;
    }
    void shutdown(signal);
  };

  // Keep handlers registered until shutdown completes — tsx exits 130 if no
  // listeners remain when its hidden SIGINT handler runs after `once` removes ours.
  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));

  await app.listen();

  const managerUrl = `http://localhost:${launchConfig.managerPort}`;
  process.stderr.write(`Local dev manager UI: ${managerUrl}\n`);
  if (launchConfig.openBrowser) void openBrowser(managerUrl);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
