import fs from 'node:fs';
import path from 'node:path';

const WEBAPP_ENV_PATH = path.resolve(__dirname, '../../../.env.local');
const BACKEND_ENV_PATH = path.resolve(__dirname, '../../../../../services/backend/.env.local');
const LOCAL_BACKEND_CONFIG_PATH = path.resolve(
  __dirname,
  '../../../../../services/backend/.convex/local/default/config.json'
);

/** Documentation section that explains the local Convex URL override. */
export const E2E_URL_DOC_PATH = 'docs/developer/e2e-testing.md#local-convex-url-override';

/** Pure parser — exported for unit tests */
export function parseEnvContent(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#') || trimmed === '') continue;
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7) : trimmed;
    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex === -1) continue;
    const key = withoutExport.slice(0, eqIndex).trim();
    const rawValue = withoutExport.slice(eqIndex + 1).trim();
    result[key] = unquoteOrStripComment(rawValue);
  }
  return result;
}

function unquoteOrStripComment(rawValue: string): string {
  if (
    (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
    (rawValue.startsWith("'") && rawValue.endsWith("'"))
  ) {
    return rawValue.slice(1, -1);
  }
  return rawValue.replace(/(^|\s)#.*$/, '').trim();
}

function readTextFile(filePath: string): string | undefined {
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch {
    return undefined;
  }
}

function readEnvFile(): Record<string, string> {
  return parseEnvContent(readTextFile(WEBAPP_ENV_PATH) ?? '');
}

function readEnvValue(key: string): string | undefined {
  return readEnvFile()[key];
}

export function getWebappPort(): string {
  const fromEnv = process.env.PORT?.trim();
  if (fromEnv) return fromEnv;
  const fromFile = readEnvValue('PORT')?.trim();
  if (fromFile) return fromFile;
  return '3000';
}

export function getWebappBaseUrl(): string {
  return `http://localhost:${getWebappPort()}`;
}

type EnvValues = Record<string, string | undefined>;

/** Raw inputs that decide which Convex deployment `pnpm dev` reaches. */
export type LocalDeploymentInput = {
  processEnv: EnvValues;
  backendEnvText: string;
  localConfigText: string | undefined;
};

/** Raw inputs that decide which Convex URL the E2E runner and seeding clients use. */
export type ConvexUrlInput = LocalDeploymentInput & {
  webappEnvText: string;
};

/** A local Convex deployment target. `url` is absent when the recorded port is unknown. */
export type LocalDevDeployment = { url?: string };

/** Hostnames that only a local Convex deployment exposes its endpoint on. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

function isLoopbackUrl(url: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function firstNonEmpty(...values: (string | undefined)[]): string | undefined {
  return values.find((value) => Boolean(value));
}

/** `ports.cloud` from a local deployment's config.json, when present and a number. */
function recordedLocalPort(configText: string | undefined): number | undefined {
  if (!configText) return undefined;
  try {
    const port = (JSON.parse(configText) as { ports?: { cloud?: unknown } }).ports?.cloud;
    return typeof port === 'number' ? port : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The local Convex deployment that `pnpm dev` starts, or undefined when the backend target is
 * hosted or unknown. Mirrors scripts/convex-target.ts: the process environment wins over
 * services/backend/.env.local. The URL comes from the recorded API port, then from a loopback
 * URL in the backend environment.
 */
export function resolveLocalDeployment(
  input: LocalDeploymentInput
): LocalDevDeployment | undefined {
  const backendEnv = parseEnvContent(input.backendEnvText);
  const deployment = firstNonEmpty(
    input.processEnv.CONVEX_DEPLOYMENT,
    backendEnv.CONVEX_DEPLOYMENT
  );
  const configuredUrl = firstNonEmpty(
    input.processEnv.VITE_CONVEX_URL,
    input.processEnv.CONVEX_URL,
    backendEnv.VITE_CONVEX_URL,
    backendEnv.CONVEX_URL
  );
  const targetsLocal = deployment
    ? deployment.startsWith('local:') || deployment.startsWith('anonymous:')
    : configuredUrl !== undefined && isLoopbackUrl(configuredUrl);
  if (!targetsLocal) return undefined;

  const port = recordedLocalPort(input.localConfigText);
  if (port !== undefined) return { url: `http://127.0.0.1:${port}` };
  return configuredUrl && isLoopbackUrl(configuredUrl) ? { url: configuredUrl } : {};
}

function endpoint(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/** True when both URLs address the same deployment. Loopback aliases count as one host. */
function sameDeploymentUrl(first: string, second: string): boolean {
  const firstEndpoint = endpoint(first);
  const secondEndpoint = endpoint(second);
  if (!firstEndpoint || !secondEndpoint) return first === second;
  if (firstEndpoint.origin === secondEndpoint.origin) return true;
  return (
    isLoopbackUrl(first) && isLoopbackUrl(second) && firstEndpoint.port === secondEndpoint.port
  );
}

/** Shared tail for every actionable URL failure. */
export function convexUrlOverrideInstructions(localUrl: string | undefined): string[] {
  return [
    'Set the override to the deployment the webapp uses:',
    localUrl
      ? `  NEXT_PUBLIC_CONVEX_URL=${localUrl} pnpm e2e`
      : '  NEXT_PUBLIC_CONVEX_URL=<url> pnpm e2e',
    'Restart `pnpm dev` after you change apps/webapp/.env.local.',
    `See ${E2E_URL_DOC_PATH}.`,
  ];
}

export function convexUrlMismatchMessage(reachedUrl: string, localUrl: string | undefined): string {
  return [
    `E2E seeding would reach ${reachedUrl} from NEXT_PUBLIC_CONVEX_URL in apps/webapp/.env.local.`,
    localUrl
      ? `\`pnpm dev\` starts the local Convex deployment at ${localUrl}.`
      : '`pnpm dev` starts a local Convex deployment. Read its URL from the `pnpm dev` output.',
    ...convexUrlOverrideInstructions(localUrl),
  ].join('\n');
}

export function convexUrlMissingMessage(localUrl: string | undefined): string {
  return [
    'NEXT_PUBLIC_CONVEX_URL is not set in apps/webapp/.env.local or the process environment.',
    localUrl
      ? `A local Convex deployment is recorded at ${localUrl}.`
      : 'Find the Convex URL in the `pnpm dev` output.',
    ...convexUrlOverrideInstructions(localUrl),
  ].join('\n');
}

/**
 * Resolve the Convex URL used by the seeding clients. The process environment wins, so a
 * runner can point every seeding spec at the deployment that `pnpm dev` started.
 */
export function resolveConvexUrl(input: ConvexUrlInput): string {
  const fromEnv = input.processEnv.NEXT_PUBLIC_CONVEX_URL?.trim();
  if (fromEnv) return fromEnv;

  const fromFile = parseEnvContent(input.webappEnvText).NEXT_PUBLIC_CONVEX_URL?.trim();
  const localDeployment = resolveLocalDeployment(input);
  if (!fromFile) throw new Error(convexUrlMissingMessage(localDeployment?.url));
  if (
    localDeployment &&
    (!localDeployment.url || !sameDeploymentUrl(fromFile, localDeployment.url))
  ) {
    throw new Error(convexUrlMismatchMessage(fromFile, localDeployment.url));
  }
  return fromFile;
}

/** The local deployment that `pnpm dev` starts, read from this checkout. */
export function getLocalDeployment(): LocalDevDeployment | undefined {
  return resolveLocalDeployment({
    processEnv: process.env,
    backendEnvText: readTextFile(BACKEND_ENV_PATH) ?? '',
    localConfigText: readTextFile(LOCAL_BACKEND_CONFIG_PATH),
  });
}

export function getConvexUrl(): string {
  return resolveConvexUrl({
    processEnv: process.env,
    webappEnvText: readTextFile(WEBAPP_ENV_PATH) ?? '',
    backendEnvText: readTextFile(BACKEND_ENV_PATH) ?? '',
    localConfigText: readTextFile(LOCAL_BACKEND_CONFIG_PATH),
  });
}
