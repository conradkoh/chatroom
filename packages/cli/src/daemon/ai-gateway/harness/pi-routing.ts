import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { dirname } from 'node:path';

import { parseJsonc } from '../../../infrastructure/services/workspace/jsonc.js';
import {
  getActiveAiGatewayPiModelsPath,
  getActiveAiGatewayRouting,
} from '../runtime/active-routing.js';
import type { HarnessGatewayRouting } from '../types.js';

export interface PiGatewayModelsInput {
  userModelsPath: string;
  targetPath: string;
  routing: HarnessGatewayRouting;
}

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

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

/**
 * Write the daemon-managed Pi models file under the gateway directory.
 * Copies the user's models file when present without modifying it, then points
 * opencode-go at the local gateway.
 */
export async function writePiGatewayModels(input: PiGatewayModelsInput): Promise<void> {
  const userConfig = await readUserModels(input.userModelsPath);
  const providers = isRecord(userConfig.providers) ? { ...userConfig.providers } : {};
  const provider = isRecord(providers['opencode-go']) ? { ...providers['opencode-go'] } : {};
  const headers = isRecord(provider.headers) ? { ...provider.headers } : {};

  headers['x-chatroom-gateway-token'] = input.routing.token;
  providers['opencode-go'] = {
    ...provider,
    baseUrl: input.routing.baseUrl,
    headers,
  };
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
  if (!getActiveAiGatewayRouting()) return undefined;
  const modelsPath = getActiveAiGatewayPiModelsPath();
  return modelsPath ? { modelsPath } : undefined;
}
