/**
 * Server-side model catalog (SSOT) for the one SDK harness whose model list
 * cannot be enumerated locally: the Claude SDK model list.
 *
 * Codex (`codex-sdk`) models are discovered at runtime by the daemon from the
 * machine's own Codex CLI catalog (`packages/cli/src/daemon/infrastructure/
 * local/harness/services/codex-sdk/codex-sdk-model-catalog.ts`) — never
 * curated here, so a new Codex model release needs no Chatroom release.
 * Cursor (`cursor-sdk`) models are discovered at runtime via
 * `Cursor.models.list()` in the daemon.
 *
 * The daemon fetches this list at boot and on manual refresh via
 * `api.harnesses.<harness>.listModels`; the CLI never embeds this data.
 * Updating a list here reaches every daemon on its next refresh — no CLI
 * release needed.
 *
 * Entries are model variant strings (see `model-variant.ts`): plain ids for
 * default behavior plus every variant combination, e.g.
 * `'claude-opus-5-5[effort=high]'`.
 */

import type { AgentHarness } from '../agent';
import {
  CLAUDE_CATALOG_BASE_MODEL_IDS,
  CLAUDE_MODEL_VARIANT_COMBINATIONS,
} from './claude.model-variants';
import { prefixCatalogModels } from './model-provider';
import { expandModelVariantCatalog } from './model-variant';

/** Harness ids with a server-curated catalog. */
export type CatalogBackedHarness = Extract<AgentHarness, 'claude-sdk'>;

/**
 * Harnesses whose models are discovered on the machine and whose discovery
 * contract treats an empty read as a failure (never as an authoritative empty
 * list). The persistence layer must not let an empty write replace a stored
 * non-empty list for these harnesses; removal is expressed by uninstalling the
 * harness (dropping it from `availableHarnesses`).
 *
 * This is a write policy shared by the daemon and the backend — not a model list.
 */
export const LOCAL_DISCOVERY_ONLY_HARNESSES = [
  'codex-sdk',
] as const satisfies readonly AgentHarness[];

const claudeModelVariants = () =>
  prefixCatalogModels(
    'anthropic',
    expandModelVariantCatalog(CLAUDE_CATALOG_BASE_MODEL_IDS, CLAUDE_MODEL_VARIANT_COMBINATIONS)
  );

export const HARNESS_MODEL_CATALOG: Record<CatalogBackedHarness, readonly string[]> = {
  'claude-sdk': claudeModelVariants(),
};
