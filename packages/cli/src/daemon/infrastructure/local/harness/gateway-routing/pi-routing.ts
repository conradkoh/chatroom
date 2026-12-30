import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { dirname } from 'node:path';

import { getActiveAIGatewayPiModelsPath, getActiveAIGatewayRouting } from './active-routing.js';
import { GATEWAY_PROVIDER_ID, GATEWAY_TOKEN_HEADER } from './constants.js';
import type { HarnessGatewayRouting } from './constants.js';
import { parseJsonc } from '../../../../../infrastructure/services/workspace/jsonc.js';
import {
  gatewayBaseModelId,
  isGatewayChatModel,
  type OpencodeProviderModel,
} from '../services/opencode-sdk/opencode-model-catalog.js';
import { importBundledPiSdk } from '../services/pi-sdk/pi-sdk-package.js';
import { PI_THINKING_LEVELS } from '../services/pi-sdk/pure.js';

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

function positiveTokenLimit(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function firstPositiveLimit(
  models: readonly OpencodeProviderModel[],
  key: 'context' | 'output'
): number | undefined {
  for (const model of models) {
    const limit = isRecord(model.limit) ? model.limit[key] : undefined;
    const value = positiveTokenLimit(limit);
    if (value !== undefined) return value;
  }
  return undefined;
}

function readLiveLimit(models: readonly OpencodeProviderModel[]): {
  contextWindow?: number;
  maxTokens?: number;
} {
  const contextWindow = firstPositiveLimit(models, 'context');
  const maxTokens = firstPositiveLimit(models, 'output');
  return {
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  };
}

function readLiveName(baseModel: string, models: readonly OpencodeProviderModel[]): string {
  for (const model of models) {
    const trimmed = typeof model.name === 'string' ? model.name.trim() : '';
    if (trimmed) return trimmed;
  }
  return baseModel;
}

function collectLiveVariantIds(models: readonly OpencodeProviderModel[]): string[] {
  const ids = models.flatMap((model) => (model.variants ?? []).map((variant) => variant?.id));
  const unique = new Set(ids);
  return [...unique].filter((id): id is string => typeof id === 'string' && id.length > 0);
}

function buildThinkingLevelMap(
  variantIds: readonly string[]
): Record<string, string | null> | undefined {
  if (!PI_THINKING_LEVELS.some((level) => variantIds.includes(level))) return undefined;
  const map: Record<string, string | null> = {};
  for (const level of PI_THINKING_LEVELS) {
    map[level] = variantIds.includes(level) ? level : null;
  }
  return map;
}

function synthesizePiGatewayModelDefinition(
  baseModel: string,
  models: readonly OpencodeProviderModel[]
): PiGatewayModelDefinition {
  const thinkingLevelMap = buildThinkingLevelMap(collectLiveVariantIds(models));
  return {
    id: baseModel,
    name: readLiveName(baseModel, models),
    api: 'openai-completions',
    reasoning: thinkingLevelMap !== undefined,
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ...readLiveLimit(models),
    compat: { supportsStore: false, supportsStrictMode: true, maxTokensField: 'max_tokens' },
  };
}

function addLiveModel(
  groups: Map<string, OpencodeProviderModel[]>,
  baseModel: string,
  model: OpencodeProviderModel
): void {
  const existing = groups.get(baseModel);
  if (existing) existing.push(model);
  else groups.set(baseModel, [model]);
}

function groupLiveBaseModels(
  liveModels: readonly OpencodeProviderModel[]
): Map<string, OpencodeProviderModel[]> {
  const groups = new Map<string, OpencodeProviderModel[]>();
  for (const model of liveModels) {
    if (!isGatewayChatModel(model)) continue;
    const baseModel = gatewayBaseModelId(model);
    if (!baseModel) continue;
    addLiveModel(groups, baseModel, model);
  }
  return groups;
}

/**
 * Build Pi gateway definitions with the live catalog as the source of truth:
 * one definition per live base model in live order. A live id that matches a
 * bundled definition reuses it unchanged; any other live id is synthesized
 * from the live fields. An empty live catalog falls back to the bundled
 * definitions in bundled order.
 */
export function buildPiGatewayModelDefinitions(input: {
  liveModels: readonly OpencodeProviderModel[];
  bundled: readonly PiGatewayModelDefinition[];
}): PiGatewayModelDefinition[] {
  const groups = groupLiveBaseModels(input.liveModels);
  if (groups.size === 0) {
    return input.bundled.map((definition) => ({ ...definition }));
  }
  const bundledById = new Map(input.bundled.map((definition) => [definition.id, definition]));
  return [...groups.entries()].map(
    ([baseModel, models]) =>
      bundledById.get(baseModel) ?? synthesizePiGatewayModelDefinition(baseModel, models)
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
 * `providers["opencode-go"]`, and declares the gateway provider from the supplied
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
