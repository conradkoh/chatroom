/**
 * Pure readers for the live `opencode-go` gateway catalog.
 *
 * Shared by the Pi and DeepSeek gateway model builders so both harnesses agree
 * on which live models exist and what their name, limits, and variants mean.
 * This module imports nothing from the OpenCode SDK client package.
 */

const OPENCODE_GO_PROVIDER_ID = 'opencode-go';

/** Minimal live-catalog model shape shared by the Pi and DeepSeek builders. */
export interface LiveGatewayModel {
  id: string;
  modelID?: string | undefined;
  providerID: string;
  name: string;
  variants?: readonly { id: string }[] | undefined;
  limit?: unknown;
  type?: string | undefined;
  enabled?: boolean | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True when the model is an enabled `opencode-go` chat model the gateway can route. */
export function isGatewayChatModel(
  model: Pick<LiveGatewayModel, 'providerID' | 'enabled' | 'type'>
): boolean {
  if (model.providerID !== OPENCODE_GO_PROVIDER_ID || model.enabled === false) return false;
  return model.type === undefined || model.type === 'chat';
}

/** Trimmed base model id for a gateway model; `modelID` wins over `id` when present. */
export function gatewayBaseModelId(model: Pick<LiveGatewayModel, 'modelID' | 'id'>): string {
  return (model.modelID ?? model.id).trim();
}

function addLiveModel(
  groups: Map<string, LiveGatewayModel[]>,
  baseModel: string,
  model: LiveGatewayModel
): void {
  const existing = groups.get(baseModel);
  if (existing) existing.push(model);
  else groups.set(baseModel, [model]);
}

/** Filter eligible live models and group them by base model id in live order. */
export function groupLiveGatewayBaseModels(
  liveModels: readonly LiveGatewayModel[]
): Map<string, LiveGatewayModel[]> {
  const groups = new Map<string, LiveGatewayModel[]>();
  for (const model of liveModels) {
    if (!isGatewayChatModel(model)) continue;
    const baseModel = gatewayBaseModelId(model);
    if (baseModel) addLiveModel(groups, baseModel, model);
  }
  return groups;
}

/** First non-empty trimmed live name for a base model, else the base id. */
export function readLiveGatewayModelName(
  baseModel: string,
  models: readonly LiveGatewayModel[]
): string {
  for (const model of models) {
    const trimmed = typeof model.name === 'string' ? model.name.trim() : '';
    if (trimmed) return trimmed;
  }
  return baseModel;
}

function positiveTokenLimit(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function firstPositiveLimit(
  models: readonly LiveGatewayModel[],
  key: 'context' | 'output'
): number | undefined {
  for (const model of models) {
    const limit = isRecord(model.limit) ? model.limit[key] : undefined;
    const value = positiveTokenLimit(limit);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** First positive finite token limits for one base model; invalid values are omitted. */
export function readLiveGatewayModelLimit(models: readonly LiveGatewayModel[]): {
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

/** Ordered unique non-empty variant ids across the entries for one base model. */
export function collectLiveGatewayVariantIds(models: readonly LiveGatewayModel[]): string[] {
  const ids = models.flatMap((model) => (model.variants ?? []).map((variant) => variant?.id));
  const unique = new Set(ids);
  return [...unique].filter((id): id is string => typeof id === 'string' && id.length > 0);
}
