/**
 * Server-side model catalog for SDK harnesses.
 *
 * - Claude (`claude-sdk`): authoritative server catalog. The daemon overlays
 *   this list onto local discovery, so adding an entry here reaches every
 *   daemon on its next refresh without a CLI release.
 * - Codex (`codex-sdk`): FROZEN COMPATIBILITY / COLD FALLBACK only. Live model
 *   availability belongs to the Codex runtime discovered by the daemon; a
 *   nonempty runtime `model/list` result wins. This list is used only when
 *   there is no usable discovery or previously pushed snapshot (cold start) and
 *   by older daemons that predate runtime discovery. Do not curate new Codex
 *   releases here.
 *
 * Cursor (`cursor-sdk`) models are discovered at runtime via
 * `Cursor.models.list()` in the daemon — not curated here.
 *
 * The daemon fetches these lists at boot and on manual refresh via
 * `api.harnesses.<harness>.listModels`; the CLI never embeds this data.
 *
 * Entries are model variant strings (see `model-variant.ts`): plain ids for
 * default behavior plus every variant combination, e.g.
 * `'gpt-5.6-terra[reasoning=high]'`.
 */

import type { AgentHarness } from '../agent';
import {
  CLAUDE_CATALOG_BASE_MODEL_IDS,
  CLAUDE_MODEL_VARIANT_COMBINATIONS,
} from './claude.model-variants';
import {
  CODEX_MODEL_VARIANT_COMBINATIONS,
  type CodexReasoningLevel,
} from './codex-sdk.model-variants';
import { prefixCatalogModels } from './model-provider';
import { expandModelVariantCatalog } from './model-variant';

/** Harness ids with a server-curated catalog endpoint. */
export type CatalogBackedHarness = Extract<AgentHarness, 'codex-sdk' | 'claude-sdk'>;
const claudeModelVariants = () =>
  prefixCatalogModels(
    'anthropic',
    expandModelVariantCatalog(CLAUDE_CATALOG_BASE_MODEL_IDS, CLAUDE_MODEL_VARIANT_COMBINATIONS)
  );

// ─── Codex fallback (typed template strings — fallback entries are compile-checked) ───

/**
 * Legacy Codex model ids kept as the frozen cold-start fallback.
 *
 * FALLBACK ONLY: this is not a live allowlist, a runtime model-ID validator, or
 * a capability guarantee. The Codex runtime discovered by the daemon owns live
 * availability; a nonempty discovery result always wins.
 */
export type CodexModelId =
  | 'gpt-6-astra'
  | 'gpt-6.1-sol'
  | 'gpt-6-sol'
  | 'gpt-6-luna'
  | 'gpt-5.6-terra'
  | 'gpt-5.6-luna'
  | 'gpt-5.6-sol'
  | 'gpt-5.5'
  | 'gpt-5.4-mini';

/** Fallback variant strings for the legacy ids above. Not a live capability set. */
export type CodexModelVariantString =
  CodexModelId | `${CodexModelId}[reasoning=${CodexReasoningLevel}]`;

const CODEX_MODEL_IDS: readonly CodexModelId[] = [
  'gpt-6-astra',
  'gpt-6.1-sol',
  'gpt-6-sol',
  'gpt-6-luna',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gpt-5.6-sol',
  'gpt-5.5',
  'gpt-5.4-mini',
];

/**
 * Fallback-only exclusion list: legacy Codex models that historically did not
 * support `reasoning=none`. Kept with the frozen fallback data; it says nothing
 * about live runtime capabilities.
 *
 * - GPT-6 Astra: https://developers.openai.com/api/docs/models/gpt-6-astra
 * - GPT-6.1 Sol: https://developers.openai.com/api/docs/models/gpt-6.1-sol
 */
const CODEX_MODELS_WITHOUT_NONE: ReadonlySet<CodexModelId> = new Set([
  'gpt-6-astra',
  'gpt-6.1-sol',
]);
const CODEX_MODEL_VARIANTS_WITHOUT_NONE = CODEX_MODEL_VARIANT_COMBINATIONS.filter(
  (combination) => !('reasoning' in combination && combination.reasoning === 'none')
);

/**
 * Fallback projection: plain id (harness default) plus each legacy model's
 * supported reasoning levels. Models in `CODEX_MODELS_WITHOUT_NONE` omit
 * `reasoning=none`. Used only when runtime discovery and the previous snapshot
 * are both empty.
 */
function codexModelVariants(): CodexModelVariantString[] {
  return prefixCatalogModels(
    'openai',
    CODEX_MODEL_IDS.flatMap((id) =>
      expandModelVariantCatalog(
        [id],
        CODEX_MODELS_WITHOUT_NONE.has(id)
          ? CODEX_MODEL_VARIANTS_WITHOUT_NONE
          : CODEX_MODEL_VARIANT_COMBINATIONS
      )
    )
  ) as CodexModelVariantString[];
}

// ─── Catalog ────────────────────────────────────────────────────────────────

export const HARNESS_MODEL_CATALOG: Record<CatalogBackedHarness, readonly string[]> = {
  'codex-sdk': codexModelVariants(),
  'claude-sdk': claudeModelVariants(),
};
