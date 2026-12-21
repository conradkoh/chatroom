// fallow-ignore-file code-duplication complexity
/**
 * DeepSeek Harness gateway routing.
 *
 * Owns the gateway-owned DeepSeek model definitions, the daemon-managed YAML patch
 * file that declares `chatroom-local-ai-gateway` to a `dsh --profile sdk` process,
 * and the shared env/model constants. The patch layer inserts one
 * `@deepseek-ai/dsh-llm-pi-ai/provider` row so user routes stay intact. The token
 * reaches the child through the environment; the patch holds only a `!!js` env
 * expression, never the token value.
 */

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { dirname } from 'node:path';

import { Document, Scalar } from 'yaml';

import { GATEWAY_TOKEN_HEADER } from '../config/token.js';
import { GATEWAY_PROVIDER_ID } from '../types.js';
import type { HarnessGatewayRouting } from '../types.js';

// fallow-ignore-next-line unused-export
export const DEEPSEEK_GATEWAY_PATCH_ID = 'llm-pi-ai-chatroom-gateway';
export const DEEPSEEK_GATEWAY_TOKEN_ENV = 'CHATROOM_LOCAL_AI_GATEWAY_TOKEN';
export const DEEPSEEK_GATEWAY_API_KEY_ENV = 'CHATROOM_LOCAL_AI_GATEWAY_API_KEY';
/** Non-secret bearer value: the gateway replaces `authorization` with the stored connection key. */
export const DEEPSEEK_GATEWAY_API_KEY_VALUE = 'chatroom-local-ai-gateway';

export type DeepseekReasoningLevel = 'off' | 'low' | 'high' | 'max';

export interface DeepseekGatewayModelDefinition {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoningEfforts?: Partial<Record<DeepseekReasoningLevel, string | null>>;
}

/** Gateway-owned DeepSeek models. Independent of OpenCode and Pi catalogs. */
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

/** Load a fresh copy of the gateway-owned DeepSeek model definitions. */
export async function loadDeepseekGatewayModelDefinitions(): Promise<
  DeepseekGatewayModelDefinition[]
> {
  return DEEPSEEK_GATEWAY_MODEL_DEFINITIONS.map(cloneDefinition);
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
  return {
    provider: GATEWAY_PROVIDER_ID,
    displayName: 'Chatroom Local AI Gateway',
    apiKeyEnv: DEEPSEEK_GATEWAY_API_KEY_ENV,
    api: 'openai-completions',
    baseURL: gatewayBaseUrl(routing),
    compat: { thinkingFormat: 'deepseek' },
    headers: { [GATEWAY_TOKEN_HEADER]: tokenExpression },
    models: models.map((model) => ({
      id: model.id,
      ...(model.name === undefined ? {} : { name: model.name }),
      ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
      ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
      ...(model.reasoningEfforts === undefined
        ? {}
        : { reasoningEfforts: { ...model.reasoningEfforts } }),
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
