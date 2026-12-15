import { decodeModelVariant } from '@workspace/backend/src/domain/entities/harness/model-variant.js';

export interface ModelGroup {
  model: string;
  variants: string[];
}

/** Filter the OpenCode catalog to `opencode-go` entries and group them by base model ID. */
// fallow-ignore-next-line complexity
export function groupOpencodeGoCatalog(catalog: string[]): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  for (const entry of catalog) {
    if (!entry.startsWith('opencode-go/')) continue;
    const raw = entry.slice('opencode-go/'.length);
    if (!raw) continue;
    let model: string;
    try {
      model = decodeModelVariant(raw).model;
    } catch {
      const bracket = raw.indexOf('[');
      model = bracket === -1 ? raw : raw.slice(0, bracket);
    }
    if (!model) continue;
    let group = groups.get(model);
    if (!group) {
      group = { model, variants: [] };
      groups.set(model, group);
    }
    if (!group.variants.includes(raw)) group.variants.push(raw);
  }
  return [...groups.values()];
}
