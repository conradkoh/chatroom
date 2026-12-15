import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { dirname } from 'node:path';

import { parseJsonc } from '../../../infrastructure/services/workspace/jsonc.js';
import { importBundledPiSdk } from '../../infrastructure/local/harness/services/pi-sdk/pi-sdk-package.js';
import { GATEWAY_TOKEN_HEADER } from '../config/token.js';
import {
  getActiveAIGatewayPiModelsPath,
  getActiveAIGatewayRouting,
} from '../runtime/active-routing.js';
import { GATEWAY_PROVIDER_ID } from '../types.js';
import type { HarnessGatewayRouting } from '../types.js';

export interface PiGatewayModelsInput {
  userModelsPath: string;
  targetPath: string;
  routing: HarnessGatewayRouting;
}

export interface PiGatewayModelDefinition {
  id: string;
  [field: string]: unknown;
}

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const OPENCODE_GO_PROVIDER_ID = 'opencode-go';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

async function readUserModels(userModelsPath: string): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await fs.readFile(userModelsPath, 'utf8');
  } catch (error) {
    if (isEnoent(error)) return {};
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = parseJsonc(raw);
  } catch {
    throw new Error('Pi models.json could not be parsed');
  }
  if (!isRecord(parsed)) {
    throw new Error('Pi models.json must be a JSON object');
  }
  return parsed;
}

function stripPiGatewayModelDefinition(
  entry: Record<string, unknown> & { id: string }
): PiGatewayModelDefinition {
  const definition: Record<string, unknown> = { ...entry };
  delete definition.provider;
  delete definition.baseUrl;
  delete definition.type;
  return definition as PiGatewayModelDefinition;
}

/** Load bundled `opencode-go` model definitions without reading any user models file. */
export async function loadPiGatewayModelDefinitions(): Promise<PiGatewayModelDefinition[]> {
  const sdk = await importBundledPiSdk();
  const runtime = await sdk.ModelRuntime.create({ modelsPath: null });
  return runtime.getModels(OPENCODE_GO_PROVIDER_ID).map((entry) =>
    // Pi model entries carry extra fields beyond the SDK type; copy them to JSON.
    stripPiGatewayModelDefinition(entry as unknown as Record<string, unknown> & { id: string })
  );
}

/** Build the Pi custom provider that routes gateway-prefixed models through the local proxy. */
// fallow-ignore-next-line unused-export
export function buildPiGatewayProvider(
  models: readonly PiGatewayModelDefinition[],
  routing: HarnessGatewayRouting
): Record<string, unknown> | undefined {
  if (models.length === 0) return undefined;
  return {
    name: 'Chatroom Local AI Gateway',
    baseUrl: routing.baseUrl,
    apiKey: 'chatroom-local-ai-gateway',
    headers: { [GATEWAY_TOKEN_HEADER]: routing.token },
    compat: {
      sendSessionAffinityHeaders: true,
      sessionAffinityFormat: 'openai',
      promptCacheKeyMode: 'enabled',
    },
    models: models.map((model) => ({ ...model })),
  };
}

/**
 * Write the daemon-managed Pi models file under the gateway directory.
 * Copies the user's models file when present without modifying it, preserves
 * `providers["opencode-go"]`, and declares the gateway provider from bundled
 * definitions. Throws when no gateway definitions exist, so a ready gateway
 * always has a declared provider and a user-defined gateway provider stays
 * untouched.
 */
export async function writePiGatewayModels(
  input: PiGatewayModelsInput & {
    gatewayModels: readonly PiGatewayModelDefinition[];
  }
): Promise<void> {
  const gatewayProvider = buildPiGatewayProvider(input.gatewayModels, input.routing);
  if (!gatewayProvider) {
    throw new Error('AI Gateway Pi model definitions are unavailable');
  }
  const userConfig = await readUserModels(input.userModelsPath);
  const providers = isRecord(userConfig.providers) ? { ...userConfig.providers } : {};
  providers[GATEWAY_PROVIDER_ID] = gatewayProvider;
  const output = { ...userConfig, providers };

  const dir = dirname(input.targetPath);
  await fs.mkdir(dir, { recursive: true, mode: DIR_MODE });
  await fs.chmod(dir, DIR_MODE);
  const temp = `${input.targetPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  try {
    await fs.writeFile(temp, `${JSON.stringify(output, null, 2)}\n`, { mode: FILE_MODE });
    await fs.rename(temp, input.targetPath);
    // writeFile's mode only applies on create; tighten an existing file too.
    await fs.chmod(input.targetPath, FILE_MODE);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Runtime creation options for the in-process Pi SDK while the gateway is ready. */
export function getActivePiModelRuntimeOptions(): { modelsPath: string } | undefined {
  if (!getActiveAIGatewayRouting()) return undefined;
  const modelsPath = getActiveAIGatewayPiModelsPath();
  return modelsPath ? { modelsPath } : undefined;
}
