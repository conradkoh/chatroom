// fallow-ignore-file code-duplication complexity
/**
 * DeepSeek Harness gateway routing.
 *
 * Owns the gateway-owned DeepSeek model definitions, the live-catalog builder
 * that derives the gateway model list from the live `opencode-go` catalog with
 * the static definitions as the id-match source and empty-live fallback, the
 * daemon-managed YAML patch file that declares `chatroom-local-ai-gateway` to a
 * `dsh --profile sdk` process, and the shared env/model constants. The patch
 * layer inserts one `@deepseek-ai/dsh-llm-pi-ai/provider` row so user routes
 * stay intact. The token and session id reach the child through the
 * environment; the patch holds only `!!js` env expressions, never the token or
 * session value.
 */

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { dirname } from 'node:path';

import { DEEPSEEK_THINKING_LEVEL_VALUES } from '@workspace/backend/src/domain/entities/harness/deepseek-sdk.model-variants.js';
import { Document, Scalar } from 'yaml';

import { GATEWAY_PROVIDER_ID, GATEWAY_TOKEN_HEADER } from './constants.js';
import type { HarnessGatewayRouting } from './constants.js';
import {
  collectLiveGatewayVariantIds,
  groupLiveGatewayBaseModels,
  readLiveGatewayModelLimit,
  readLiveGatewayModelName,
  type LiveGatewayModel,
} from './live-model-catalog.js';

// fallow-ignore-next-line unused-export
export const DEEPSEEK_GATEWAY_PATCH_ID = 'llm-pi-ai-chatroom-gateway';
export const DEEPSEEK_GATEWAY_TOKEN_ENV = 'CHATROOM_LOCAL_AI_GATEWAY_TOKEN';
export const DEEPSEEK_GATEWAY_SESSION_ENV = 'CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID';
// fallow-ignore-next-line unused-export
export const DEEPSEEK_GATEWAY_SESSION_HEADER = 'x-opencode-session';
export const DEEPSEEK_GATEWAY_API_KEY_ENV = 'CHATROOM_LOCAL_AI_GATEWAY_API_KEY';
/** Non-secret bearer value: the gateway replaces `authorization` with the stored connection key. */
export const DEEPSEEK_GATEWAY_API_KEY_VALUE = 'chatroom-local-ai-gateway';

export type DeepseekReasoningLevel = (typeof DEEPSEEK_THINKING_LEVEL_VALUES)[number];

export type DeepseekGatewayThinkingFormat = 'deepseek' | 'openai';

export interface DeepseekGatewayModelDefinition {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoningEfforts?: Partial<Record<DeepseekReasoningLevel, string | null>>;
  /** Per-model `compat.thinkingFormat`; omitted inherits the route-level `deepseek` format. */
  thinkingFormat?: DeepseekGatewayThinkingFormat;
}

/**
 * Static gateway-owned DeepSeek models. The id-match source and empty-live
 * fallback for the live gateway catalog.
 */
// fallow-ignore-next-line unused-export
export const DEEPSEEK_GATEWAY_MODEL_DEFINITIONS: readonly DeepseekGatewayModelDefinition[] = [
  {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
  },
];

function cloneDefinition(model: DeepseekGatewayModelDefinition): DeepseekGatewayModelDefinition {
  return {
    ...model,
    ...(model.reasoningEfforts ? { reasoningEfforts: { ...model.reasoningEfforts } } : {}),
  };
}

/** Load a fresh copy of the static gateway-owned DeepSeek model definitions. */
export async function loadDeepseekGatewayModelDefinitions(): Promise<
  DeepseekGatewayModelDefinition[]
> {
  return DEEPSEEK_GATEWAY_MODEL_DEFINITIONS.map(cloneDefinition);
}

const LIVE_DEEPSEEK_REASONING_LEVELS: readonly DeepseekReasoningLevel[] =
  DEEPSEEK_THINKING_LEVEL_VALUES.filter((level) => level !== 'off');

function liveReasoningEfforts(
  variantIds: readonly string[]
): DeepseekGatewayModelDefinition['reasoningEfforts'] | undefined {
  const matched = LIVE_DEEPSEEK_REASONING_LEVELS.filter((level) => variantIds.includes(level));
  if (matched.length === 0) return undefined;
  const efforts: Partial<Record<DeepseekReasoningLevel, string | null>> = { off: null };
  for (const level of matched) efforts[level] = level;
  return efforts;
}

function positiveInteger(value: number | undefined): number | undefined {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : undefined;
}

function synthesizeDeepseekGatewayModelDefinition(
  baseModel: string,
  models: readonly LiveGatewayModel[]
): DeepseekGatewayModelDefinition {
  const limit = readLiveGatewayModelLimit(models);
  const contextWindow = positiveInteger(limit.contextWindow);
  const maxTokens = positiveInteger(limit.maxTokens);
  const reasoningEfforts = liveReasoningEfforts(collectLiveGatewayVariantIds(models));
  return {
    id: baseModel,
    name: readLiveGatewayModelName(baseModel, models),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
    thinkingFormat: 'openai',
  };
}

/**
 * Build DeepSeek gateway definitions with the live catalog as the source of
 * truth: one definition per live base model in live order. A live id that
 * matches a static definition reuses it unchanged; any other live id is
 * synthesized from the live fields. An empty live catalog falls back to the
 * static definitions in static order.
 */
export function buildDeepseekGatewayModelDefinitions(input: {
  liveModels: readonly LiveGatewayModel[];
  bundled: readonly DeepseekGatewayModelDefinition[];
}): DeepseekGatewayModelDefinition[] {
  const groups = groupLiveGatewayBaseModels(input.liveModels);
  if (groups.size === 0) return input.bundled.map(cloneDefinition);
  const bundledById = new Map(input.bundled.map((definition) => [definition.id, definition]));
  return [...groups.entries()].map(([baseModel, models]) => {
    const bundled = bundledById.get(baseModel);
    return bundled
      ? cloneDefinition(bundled)
      : synthesizeDeepseekGatewayModelDefinition(baseModel, models);
  });
}

function gatewayBaseUrl(routing: HarnessGatewayRouting): string {
  return `${routing.baseUrl.replace(/\/+$/, '')}/v1`;
}

/** Build the `@deepseek-ai/dsh-llm-pi-ai/provider` route config, or undefined for no models. */
// fallow-ignore-next-line unused-export
export function buildDeepseekGatewayRouteConfig(
  models: readonly DeepseekGatewayModelDefinition[],
  routing: HarnessGatewayRouting
): Record<string, unknown> | undefined {
  if (models.length === 0) return undefined;
  const tokenExpression = new Scalar(`process.env.${DEEPSEEK_GATEWAY_TOKEN_ENV}`);
  tokenExpression.tag = 'tag:yaml.org,2002:js';
  const sessionExpression = new Scalar(`process.env.${DEEPSEEK_GATEWAY_SESSION_ENV}`);
  sessionExpression.tag = 'tag:yaml.org,2002:js';
  return {
    provider: GATEWAY_PROVIDER_ID,
    displayName: 'Chatroom Local AI Gateway',
    apiKeyEnv: DEEPSEEK_GATEWAY_API_KEY_ENV,
    api: 'openai-completions',
    baseURL: gatewayBaseUrl(routing),
    compat: { thinkingFormat: 'deepseek' },
    headers: {
      [GATEWAY_TOKEN_HEADER]: tokenExpression,
      [DEEPSEEK_GATEWAY_SESSION_HEADER]: sessionExpression,
    },
    models: models.map((model) => ({
      id: model.id,
      ...(model.name === undefined ? {} : { name: model.name }),
      ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
      ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
      ...(model.reasoningEfforts === undefined
        ? {}
        : { reasoningEfforts: { ...model.reasoningEfforts } }),
      ...(model.thinkingFormat === undefined
        ? {}
        : { compat: { thinkingFormat: model.thinkingFormat } }),
    })),
  };
}

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** Write the daemon-managed DeepSeek patch layer. Removes a stale file when models are empty. */
export async function writeDeepseekGatewayPatch(input: {
  targetPath: string;
  routing: HarnessGatewayRouting;
  models: readonly DeepseekGatewayModelDefinition[];
}): Promise<boolean> {
  const routeConfig = buildDeepseekGatewayRouteConfig(input.models, input.routing);
  if (!routeConfig) {
    await fs.rm(input.targetPath, { force: true }).catch(() => undefined);
    return false;
  }
  const doc = new Document([
    {
      insert: [
        {
          id: DEEPSEEK_GATEWAY_PATCH_ID,
          name: '@deepseek-ai/dsh-llm-pi-ai/provider',
          config: routeConfig,
        },
      ],
    },
  ]);
  const text = doc.toString({ lineWidth: 0, singleQuote: true });
  const dir = dirname(input.targetPath);
  await fs.mkdir(dir, { recursive: true, mode: DIR_MODE });
  await fs.chmod(dir, DIR_MODE);
  const temp = `${input.targetPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  try {
    await fs.writeFile(temp, text, { mode: FILE_MODE });
    await fs.rename(temp, input.targetPath);
    // writeFile's mode only applies on create; tighten an existing file too.
    await fs.chmod(input.targetPath, FILE_MODE);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  return true;
}
