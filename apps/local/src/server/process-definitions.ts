import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  localConvexCloudPort,
  localConvexDeployment,
  localConvexSitePort,
} from './convex-local-config.js';
import type { ManagedProcessId, RuntimeConfig } from '../shared/protocol.js';

export type ProcessDefinition = {
  id: ManagedProcessId;
  name: string;
  cwd: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  shell?: boolean;
};

const CONVEX_ENV_FILE = 'services/backend/.convex/local-dev.env';

function resolveConvexUrl(repoRoot: string, config: RuntimeConfig): string {
  if (config.convexBackendMode !== 'local') return config.convexUrl;
  return `http://127.0.0.1:${localConvexCloudPort(repoRoot, config.convexPort)}`;
}

function writeConvexLocalEnvFile(
  repoRoot: string,
  config: RuntimeConfig,
  convexUrl: string
): string {
  const envPath = join(repoRoot, CONVEX_ENV_FILE);
  mkdirSync(join(repoRoot, 'services/backend/.convex'), { recursive: true });

  const siteUrl = `http://127.0.0.1:${localConvexSitePort(repoRoot, config.convexPort)}`;
  const lines = [
    'CONVEX_NON_INTERACTIVE=true',
    'DOCUMENT_RETENTION_DELAY=1',
    'INDEX_RETENTION_DELAY=1',
    'RETENTION_DELETE_FREQUENCY=10',
    `VITE_CONVEX_URL=${convexUrl}`,
    `VITE_CONVEX_SITE_URL=${siteUrl}`,
  ];

  const deployment = localConvexDeployment(repoRoot);
  if (deployment) lines.push(`CONVEX_DEPLOYMENT=${deployment}`);

  writeFileSync(envPath, `${lines.join('\n')}\n`, 'utf8');
  return envPath;
}

function buildLocalConvexDefinition(repoRoot: string, config: RuntimeConfig, convexUrl: string) {
  // Keep local startup on the backend's canonical dev entry point. This is
  // important because it pins the local Convex backend version and applies
  // the non-interactive retention settings without duplicating that command
  // here.
  writeConvexLocalEnvFile(repoRoot, config, convexUrl);
  const deployment = localConvexDeployment(repoRoot);
  return {
    id: 'convex' as const,
    name: 'Convex (local)',
    cwd: join(repoRoot, 'services/backend'),
    command: 'pnpm',
    args: ['run', 'dev'],
    env: {
      CONVEX_NON_INTERACTIVE: 'true',
      DOCUMENT_RETENTION_DELAY: '1',
      INDEX_RETENTION_DELAY: '1',
      RETENTION_DELETE_FREQUENCY: '10',
      VITE_CONVEX_URL: convexUrl,
      VITE_CONVEX_SITE_URL: `http://127.0.0.1:${localConvexSitePort(repoRoot, config.convexPort)}`,
      ...(deployment ? { CONVEX_DEPLOYMENT: deployment } : {}),
    },
  };
}

function buildHostedConvexDefinition(repoRoot: string) {
  return {
    id: 'convex' as const,
    name: 'Convex (hosted dev)',
    cwd: repoRoot,
    command: 'pnpm',
    args: ['--filter', '@workspace/backend', 'dev'],
    env: {},
  };
}

function buildWebappDefinition(
  repoRoot: string,
  config: RuntimeConfig,
  convexUrl: string,
  managerPort: number
) {
  const port = config.webappPort;
  const managerPortEnv = `NEXT_PUBLIC_LOCAL_MANAGER_PORT=${managerPort}`;
  return {
    id: 'webapp' as const,
    name: 'Webapp (production build)',
    cwd: repoRoot,
    command: 'sh',
    args: [
      '-c',
      `NEXT_PUBLIC_CONVEX_URL=${convexUrl} ${managerPortEnv} pnpm turbo run build --filter=@workspace/webapp --cache=local:r,remote:r && echo "Starting Next.js production server on http://localhost:${port} ..." && PORT=${port} NEXT_PUBLIC_CONVEX_URL=${convexUrl} ${managerPortEnv} pnpm --filter @workspace/webapp exec dotenv -e .env.local -- pnpm start`,
    ],
    env: {
      NODE_ENV: 'production',
      NEXT_PUBLIC_CONVEX_URL: convexUrl,
      NEXT_PUBLIC_LOCAL_MANAGER_PORT: String(managerPort),
    },
    shell: false,
  };
}

function buildDaemonDefinition(repoRoot: string, convexUrl: string, webappUrl: string) {
  // The local launcher is a single-user dev process manager. It never learns
  // the webapp sign-in user, so it cannot supply `--owner-user-id`. Daemon
  // start therefore runs without the flag here: the daemon falls back to the
  // stored credential for its backend URL and prints the backend-recorded
  // credential owner prominently at startup.
  return {
    id: 'daemon' as const,
    name: 'Chatroom Daemon',
    cwd: repoRoot,
    command: 'sh',
    args: [
      '-c',
      `pnpm exec chatroom machine daemon stop || true; pnpm turbo run build --filter=chatroom-cli --cache=local:r,remote:r && pnpm exec chatroom machine daemon start`,
    ],
    env: {
      CHATROOM_CONVEX_URL: convexUrl,
      CHATROOM_WEB_URL: webappUrl,
      CHATROOM_REPO_ROOT: repoRoot,
    },
    shell: false,
  };
}

export function buildProcessDefinitions(
  repoRoot: string,
  config: RuntimeConfig,
  managerPort = 3847
): ProcessDefinition[] {
  const convexUrl = resolveConvexUrl(repoRoot, config);
  const webappUrl = `http://localhost:${config.webappPort}`;
  const defs: ProcessDefinition[] = [];

  if (config.convexBackendMode === 'local') {
    defs.push(buildLocalConvexDefinition(repoRoot, config, convexUrl));
  } else {
    defs.push(buildHostedConvexDefinition(repoRoot));
  }

  defs.push(buildWebappDefinition(repoRoot, config, convexUrl, managerPort));
  defs.push(buildDaemonDefinition(repoRoot, convexUrl, webappUrl));

  return defs;
}
